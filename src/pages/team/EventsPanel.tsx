import { useEffect, useMemo, useRef, useState, type DragEvent } from 'react';
import { CheckRow, Figure, GenderLegend, GhostFigure } from '../../components/Figure';
import { useToast } from '../../components/Toast';
import { EmptyState, IssueList } from '../../components/ui';
import { api } from '../../lib/api';
import {
  checkAddEntry,
  checkPlaceReserve,
  evaluateTeam,
  insertReserve,
  isCompanyEvent,
  levelOf,
  reservesOf,
  teamSizeLabel,
  type EventStatus,
} from '../../lib/rules';
import { GENDER_LABEL, type EventEntry, type EventReserve, type Member } from '../../lib/types';
import type { TeamPageData } from './types';

// 項目報名：隊員以人偶顯示在中央，各項目為上下左右的拖曳框
// - 從中央拖到項目框 = 報名；項目框之間拖曳 = 換項目；拖回中央或按 × = 取消報名
// - 每個項目框下方有「候補人員名單」，預設收合，展開後才能排入；依順序排放（候補 1、候補 2…），
//   放在空位 = 排到最後，放在其他候補身上 = 插入該順位；同一項目一個人只能是正式或候補
// - 觸控裝置無法 HTML5 拖曳：先點選人偶，再點項目框（或展開的候補區）即可加入

/** 自訂拖曳資料型別，避免接收到其他來源（例如檔案）的拖曳 */
const DRAG_TYPE = 'application/x-hexagon-member';

/** 項目框依排序放在人偶群的上、左、右、下；超過四項的排在最下方 */
const SLOTS = ['top', 'left', 'right', 'bottom'] as const;

/** 項目人數上限不超過此數時，以空白人偶框顯示剩餘名額 */
const MAX_GHOSTS = 24;

/** 人偶目前所在的位置：某項目的正式名單或候補名單 */
interface Source {
  eventId: string;
  reserve: boolean;
}

interface DragState {
  memberId: string;
  /** 從哪裡拖出；null = 從中央隊員區 */
  from: Source | null;
}

/** 畫面上的正式與候補名單 */
interface Board {
  entries: EventEntry[];
  reserves: EventReserve[];
}

const sameEntry = (e: EventEntry, eventId: string, memberId: string) => e.event_id === eventId && e.member_id === memberId;

export default function EventsPanel({ data }: { data: TeamPageData }) {
  const { settings, events, members, editable, isAdmin, merged, orgNames, team, reload } = data;
  const toast = useToast();

  // 只處理以隊伍報名的項目；健力（以公司組隊）改版前留下的報名不顯示、也不計入每人項目數
  const serverBoard = useMemo<Board>(() => {
    const companyIds = new Set(events.filter(isCompanyEvent).map((e) => e.id));
    return { entries: data.entries.filter((e) => !companyIds.has(e.event_id)), reserves: data.reserves };
  }, [data.entries, data.reserves, events]);

  // 畫面上的報名紀錄：操作後立即反映；沒有進行中的操作時才以伺服器資料為準（避免連續拖曳時閃爍）
  const [board, setBoard] = useState<Board>(serverBoard);
  const { entries, reserves } = board;
  const inflight = useRef(0);
  useEffect(() => {
    if (inflight.current === 0) setBoard(serverBoard);
  }, [serverBoard]);

  const [drag, setDrag] = useState<DragState | null>(null);
  /** 展開候補名單的項目（預設全部收合） */
  const [openReserves, setOpenReserves] = useState<ReadonlySet<string>>(new Set());
  /** 拖曳經過的放置區：項目 id、'pool'、候補區 `${id}:reserve` 或候補順位 `${id}:reserve:${索引}` */
  const [over, setOver] = useState<string | null>(null);
  /** 點選模式選取的隊員 */
  const [selected, setSelected] = useState<string | null>(null);

  const status = useMemo(() => evaluateTeam(settings, events, members, entries), [settings, events, members, entries]);
  const membersById = useMemo(() => new Map(members.map((m) => [m.id, m])), [members]);
  const eventNames = useMemo(() => new Map(events.map((e) => [e.id, e.name])), [events]);
  const entriesByMember = useMemo(() => {
    const map = new Map<string, EventEntry[]>();
    for (const e of entries) map.set(e.member_id, [...(map.get(e.member_id) ?? []), e]);
    return map;
  }, [entries]);
  /** 隊員 → 候補的項目與順位（1 起算） */
  const reservesByMember = useMemo(() => {
    const map = new Map<string, { eventId: string; no: number }[]>();
    for (const ev of events) {
      reservesOf(reserves, ev.id).forEach((r, i) =>
        map.set(r.member_id, [...(map.get(r.member_id) ?? []), { eventId: ev.id, no: i + 1 }]),
      );
    }
    return map;
  }, [events, reserves]);

  // Esc 取消點選
  useEffect(() => {
    if (!selected) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setSelected(null);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [selected]);

  const selectedMember = selected ? membersById.get(selected) : undefined;
  const female = status.femaleCount;
  const male = status.memberCount - female;

  /** 排進正式名單前的檢查（與資料庫 trigger 同規則）；from 不為 null 代表從其他地方換過來 */
  function entryBlock(target: EventStatus, memberId: string, from: Source | null): string | null {
    const member = membersById.get(memberId);
    if (!member) return '找不到隊員';
    const rest = from && !from.reserve ? entries.filter((e) => !sameEntry(e, from.eventId, memberId)) : entries;
    return checkAddEntry({
      settings,
      event: target.event,
      member,
      teamEntries: rest,
      memberEntries: rest.filter((e) => e.member_id === memberId),
      isAdmin,
    });
  }

  /** 排入候補前的檢查（與 place_reserve() 同規則） */
  function reserveBlock(target: EventStatus, memberId: string): string | null {
    return checkPlaceReserve({ settings, event: target.event, member: { id: memberId }, teamReserves: reserves, isAdmin });
  }

  async function apply(update: (prev: Board) => Board, op: () => Promise<unknown>) {
    setBoard(update);
    inflight.current += 1;
    try {
      await op();
    } catch (err) {
      toast.error(err);
    } finally {
      inflight.current -= 1;
      // 全部操作完成後重新載入；失敗時伺服器資料會把畫面還原
      if (inflight.current === 0) reload();
    }
  }

  /** 候補順位（0 起算；-1 = 不在候補） */
  const reserveIndex = (eventId: string, memberId: string) =>
    reservesOf(reserves, eventId).findIndex((r) => r.member_id === memberId);

  /** 從某個位置移除後的名單 */
  const without = (prev: Board, src: Source, memberId: string): Board =>
    src.reserve
      ? { ...prev, reserves: prev.reserves.filter((r) => !sameEntry(r, src.eventId, memberId)) }
      : { ...prev, entries: prev.entries.filter((e) => !sameEntry(e, src.eventId, memberId)) };

  const removeFrom = (src: Source, memberId: string) =>
    src.reserve ? api.removeReserve(src.eventId, memberId) : api.removeEntry(src.eventId, memberId);

  /** 跨項目移動：先移除原位置再加入（避免被每人項目數上限擋住）；加入失敗時放回原位置 */
  async function moveAcross(src: Source, memberId: string, add: () => Promise<unknown>) {
    const index = src.reserve ? reserveIndex(src.eventId, memberId) : -1;
    await removeFrom(src, memberId);
    try {
      await add();
    } catch (err) {
      const back = src.reserve
        ? api.placeReserve(src.eventId, memberId, index + 1)
        : api.addEntry({ event_id: src.eventId, member_id: memberId });
      await back.catch(() => undefined);
      throw err;
    }
  }

  /** 排進正式名單；同一項目的候補會一併移出（資料庫同一個交易完成） */
  function place(target: EventStatus, memberId: string, from: Source | null) {
    const to = target.event.id;
    if (from && !from.reserve && from.eventId === to) return;
    const reason = entryBlock(target, memberId, from);
    if (reason) {
      toast.error(reason);
      return;
    }
    const entry = { event_id: to, member_id: memberId };
    const add = () => api.addEntry(entry);
    void apply(
      (prev) => {
        const next = without(from ? without(prev, from, memberId) : prev, { eventId: to, reserve: true }, memberId);
        return { ...next, entries: [...next.entries, entry] };
      },
      () => (from && from.eventId !== to ? moveAcross(from, memberId, add) : add()),
    );
  }

  /** 排入候補第 position 位（1 起算；null = 最後），或調整順序；同一項目的正式報名會一併移出 */
  function placeInReserve(target: EventStatus, memberId: string, position: number | null, from: Source | null) {
    const to = target.event.id;
    const reason = reserveBlock(target, memberId);
    if (reason) {
      toast.error(reason);
      return;
    }
    // 位置沒有改變就不送出
    const current = reserveIndex(to, memberId) + 1;
    const last = reservesOf(reserves, to).length;
    if (current > 0 && current === Math.min(position ?? last, last) && (!from || from.eventId === to)) return;
    const add = () => api.placeReserve(to, memberId, position);
    void apply(
      (prev) => {
        const next = without(from ? without(prev, from, memberId) : prev, { eventId: to, reserve: false }, memberId);
        return { ...next, reserves: insertReserve(next.reserves, to, memberId, position) };
      },
      () => (from && from.eventId !== to ? moveAcross(from, memberId, add) : add()),
    );
  }

  function unplace(src: Source, memberId: string) {
    void apply((prev) => without(prev, src, memberId), () => removeFrom(src, memberId));
  }

  function toggleReserve(eventId: string) {
    setOpenReserves((prev) => {
      const next = new Set(prev);
      if (!next.delete(eventId)) next.add(eventId);
      return next;
    });
  }

  // ---- 拖曳 ----
  function startDrag(e: DragEvent, memberId: string, from: Source | null) {
    e.dataTransfer.setData(DRAG_TYPE, memberId);
    e.dataTransfer.effectAllowed = 'move';
    setDrag({ memberId, from });
    setSelected(null);
  }

  function endDrag() {
    setDrag(null);
    setOver(null);
  }

  function dragOver(e: DragEvent, zone: string) {
    if (!drag || !e.dataTransfer.types.includes(DRAG_TYPE)) return;
    e.preventDefault();
    e.stopPropagation(); // 候補區在項目框內：以最內層的放置區為準
    e.dataTransfer.dropEffect = 'move';
    if (over !== zone) setOver(zone);
  }

  function dragLeave(e: DragEvent, zone: string) {
    if (e.currentTarget.contains(e.relatedTarget as Node | null)) return;
    setOver((cur) => (cur === zone ? null : cur));
  }

  function dropOnEvent(e: DragEvent, target: EventStatus) {
    e.preventDefault();
    const d = drag;
    endDrag();
    if (d) place(target, d.memberId, d.from);
  }

  function dropOnReserve(e: DragEvent, target: EventStatus, position: number | null) {
    e.preventDefault();
    e.stopPropagation();
    const d = drag;
    endDrag();
    if (d) placeInReserve(target, d.memberId, position, d.from);
  }

  function dropOnPool(e: DragEvent) {
    e.preventDefault();
    const d = drag;
    endDrag();
    if (d?.from) unplace(d.from, d.memberId);
  }

  const toggleSelect = (memberId: string) => setSelected((cur) => (cur === memberId ? null : memberId));

  function figureTitle(m: Member) {
    const mine = entriesByMember.get(m.id) ?? [];
    const org = merged ? ` · ${orgNames.get(m.org_id) ?? ''}` : '';
    const list = mine.length ? `：${mine.map((e) => eventNames.get(e.event_id) ?? '').join('、')}` : '';
    const waiting = reservesByMember.get(m.id) ?? [];
    const wait = waiting.length
      ? `\n候補：${waiting.map((w) => `${eventNames.get(w.eventId) ?? ''}（第 ${w.no} 順位）`).join('、')}`
      : '';
    return `${m.name}（${GENDER_LABEL[m.gender]}）${org}\n已報 ${mine.length} / ${settings.max_events_per_member} 項${list}${wait}`;
  }

  if (status.events.length === 0) {
    return <EmptyState title="目前沒有以隊伍報名的項目">請洽活動小組。</EmptyState>;
  }

  // 聯隊依公司分組顯示
  const groups = merged
    ? team.org_ids
        .map((orgId) => ({ orgId, list: members.filter((m) => m.org_id === orgId) }))
        .filter((g) => g.list.length > 0)
    : [{ orgId: '', list: members }];

  // 已達每人項目數上限的人仍可排入候補（候補不計入項目數）
  const hasReserve = status.events.some((s) => s.event.max_reserve > 0);

  const pool = (
    <section
      className={`card entry-pool ${drag?.from ? 'is-target' : ''} ${over === 'pool' ? 'is-over' : ''}`}
      onDragOver={(e) => drag?.from && dragOver(e, 'pool')}
      onDragLeave={(e) => dragLeave(e, 'pool')}
      onDrop={dropOnPool}
    >
      <header className="entry-pool-head">
        <h3>隊員 {members.length} 人</h3>
        <GenderLegend male={male} female={female} />
      </header>
      {members.length === 0 ? (
        <p className="entry-pool-empty muted small">尚無隊員，請先到「隊員名單」新增隊員。</p>
      ) : (
        <>
          <p className="entry-pool-hint muted small">
            {!editable
              ? data.isVendor
                ? '委外廠商僅供檢視。'
                : '報名已截止，僅供檢視。'
              : drag?.from
                ? drag.from.reserve
                  ? '放開即移出候補名單'
                  : '放開即取消這一項的報名'
                : `拖曳人偶到項目框報名；也可先點選人偶再點項目框。每人最多 ${settings.max_events_per_member} 項${hasReserve ? '（候補不計入）' : ''}。`}
          </p>
          {groups.map((g) => (
            <div key={g.orgId} className="entry-pool-group">
              {merged && <div className="entry-pool-org">{orgNames.get(g.orgId) ?? ''}</div>}
              <div className="figure-grid">
                {g.list.map((m) => {
                  const count = entriesByMember.get(m.id)?.length ?? 0;
                  const waiting = reservesByMember.get(m.id)?.length ?? 0;
                  const maxed = count >= settings.max_events_per_member;
                  return (
                    <Figure
                      key={m.id}
                      member={m}
                      title={figureTitle(m)}
                      badge={count > 0 ? count : waiting > 0 ? '候' : undefined}
                      badgeReserve={count === 0}
                      selected={selected === m.id || drag?.memberId === m.id}
                      dimmed={maxed}
                      onSelect={editable ? () => toggleSelect(m.id) : undefined}
                      onDragStart={editable && (!maxed || hasReserve) ? (e) => startDrag(e, m.id, null) : undefined}
                      onDragEnd={endDrag}
                    />
                  );
                })}
              </div>
            </div>
          ))}
        </>
      )}
    </section>
  );

  /** 項目框下方的候補人員名單：收合時不接受拖放，展開後依順序顯示名額 */
  function renderReserve(s: EventStatus) {
    const ev = s.event;
    const list = reservesOf(reserves, ev.id);
    if (ev.max_reserve === 0 && list.length === 0) return null;
    const open = openReserves.has(ev.id);
    const zone = `${ev.id}:reserve`;
    const memberId = drag?.memberId ?? (editable ? selected : null);
    const reason = open && memberId ? reserveBlock(s, memberId) : null;
    const clickable = open && !drag && !!selected && editable;
    const ghosts = ev.max_reserve <= MAX_GHOSTS ? Math.max(0, ev.max_reserve - list.length) : 0;
    const cls = [
      'reserve',
      open && 'is-open',
      open && memberId && (reason ? 'is-blocked' : 'is-target'),
      over?.startsWith(zone) && 'is-over',
      clickable && 'is-clickable',
    ]
      .filter(Boolean)
      .join(' ');

    return (
      <div
        className={cls}
        // 收合時擋下拖放（不冒泡到項目框，避免誤排進正式名單）
        onDragOver={(e) => {
          if (open) return dragOver(e, zone);
          e.stopPropagation();
          if (over) setOver(null);
        }}
        onDragLeave={(e) => dragLeave(e, zone)}
        onDrop={(e) => dropOnReserve(e, s, null)}
        onClick={(e) => {
          e.stopPropagation();
          if (clickable && selected) placeInReserve(s, selected, null, null);
        }}
      >
        <button
          type="button"
          className="reserve-toggle"
          aria-expanded={open}
          aria-controls={`reserve-${ev.id}`}
          onClick={(e) => {
            e.stopPropagation();
            toggleReserve(ev.id);
          }}
        >
          <span>候補人員名單</span>
          <span className="reserve-count">
            <b>{list.length}</b> / {ev.max_reserve}
          </span>
          <span className="reserve-caret" aria-hidden>
            ▾
          </span>
        </button>
        {open && (
          <div id={`reserve-${ev.id}`} className="reserve-body">
            {editable && (
              <p className={`small reserve-hint ${reason ? 'entry-zone-reason' : 'muted'}`}>
                {reason ?? '依順序遞補：新加入的排在最後，拖到其他候補身上可插入該順位。'}
              </p>
            )}
            <ol className="reserve-list">
              {list.map((r, i) => {
                const m = membersById.get(r.member_id);
                if (!m) return null;
                const slot = `${zone}:${i}`;
                return (
                  <li
                    key={m.id}
                    className={`reserve-slot ${over === slot ? 'is-over' : ''}`}
                    onDragOver={(e) => dragOver(e, slot)}
                    onDragLeave={(e) => dragLeave(e, slot)}
                    onDrop={(e) => dropOnReserve(e, s, i + 1)}
                  >
                    <span className="reserve-no">{i + 1}</span>
                    <Figure
                      member={m}
                      title={figureTitle(m)}
                      selected={selected === m.id || drag?.memberId === m.id}
                      onSelect={editable ? () => toggleSelect(m.id) : undefined}
                      onDragStart={editable ? (e) => startDrag(e, m.id, { eventId: ev.id, reserve: true }) : undefined}
                      onDragEnd={endDrag}
                      onRemove={editable ? () => unplace({ eventId: ev.id, reserve: true }, m.id) : undefined}
                      removeLabel={`把 ${m.name} 移出候補`}
                    />
                  </li>
                );
              })}
              {Array.from({ length: ghosts }, (_, k) => (
                <li
                  key={`ghost-${k}`}
                  // 拖到候補區空白處時，標出實際會排入的下一個順位
                  className={`reserve-slot ${k === 0 && over === zone && !reason ? 'is-over' : ''}`}
                  aria-hidden
                >
                  <span className="reserve-no">{list.length + k + 1}</span>
                  <GhostFigure />
                </li>
              ))}
            </ol>
          </div>
        )}
      </div>
    );
  }

  const zones = status.events.map((s, i) => {
    const ev = s.event;
    const n = s.entries.length;
    const home = drag?.from?.eventId === ev.id && !drag.from.reserve;
    // 拖曳或點選中：判斷能否放進這個項目
    const memberId = drag?.memberId ?? (editable ? selected : null);
    const active = !!memberId && !home;
    const reason = active && memberId ? entryBlock(s, memberId, drag?.from ?? null) : null;
    const clickable = !drag && !!selected && editable;
    const ghosts = ev.max_per_team <= MAX_GHOSTS ? Math.max(0, ev.max_per_team - n) : 0;
    const meta = `${teamSizeLabel(ev)}${ev.min_female > 0 ? ` · 女性至少 ${ev.min_female} 人` : ''}`;
    const cls = [
      'card',
      'entry-zone',
      `entry-zone-${SLOTS[i] ?? 'extra'}`,
      active && (reason ? 'is-blocked' : 'is-target'),
      over === ev.id && 'is-over',
      clickable && 'is-clickable',
      s.level === 'complete' && 'is-complete',
      ev.max_reserve > 0 && 'has-reserve',
    ]
      .filter(Boolean)
      .join(' ');

    return (
      <section
        key={ev.id}
        className={cls}
        onDragOver={(e) => dragOver(e, ev.id)}
        onDragLeave={(e) => dragLeave(e, ev.id)}
        onDrop={(e) => dropOnEvent(e, s)}
        onClick={clickable ? () => selected && place(s, selected, null) : undefined}
        role={clickable ? 'button' : undefined}
        tabIndex={clickable ? 0 : undefined}
        onKeyDown={
          clickable
            ? (e) => {
                // 只處理焦點在項目框本身的情況（框內的人偶、候補展開鈕有自己的按鍵行為）
                if (e.key === 'Enter' && e.target === e.currentTarget && selected) place(s, selected, null);
              }
            : undefined
        }
        aria-label={clickable ? `把 ${selectedMember?.name ?? ''} 加入「${ev.name}」` : undefined}
      >
        <header className="entry-zone-head">
          <div className="entry-zone-title">
            <h3>{ev.name}</h3>
            <span className={`small ${reason ? 'entry-zone-reason' : 'muted'}`}>{reason ?? meta}</span>
          </div>
          <div className="entry-zone-count">
            <b>{n}</b>/ {ev.max_per_team}
          </div>
        </header>
        <div className="entry-zone-body">
          {s.entries.map((e) => {
            const m = membersById.get(e.member_id);
            if (!m) return null;
            return (
              <Figure
                key={m.id}
                member={m}
                title={figureTitle(m)}
                selected={selected === m.id || drag?.memberId === m.id}
                onSelect={editable ? () => toggleSelect(m.id) : undefined}
                onDragStart={editable ? (de) => startDrag(de, m.id, { eventId: ev.id, reserve: false }) : undefined}
                onDragEnd={endDrag}
                onRemove={editable ? () => unplace({ eventId: ev.id, reserve: false }, m.id) : undefined}
                removeLabel={`取消 ${m.name} 的這項報名`}
              />
            );
          })}
          {Array.from({ length: ghosts }, (_, k) => (
            <GhostFigure key={`ghost-${k}`} />
          ))}
          {n === 0 && ghosts === 0 && <span className="entry-zone-empty">拖曳隊員到這裡</span>}
        </div>
        {renderReserve(s)}
      </section>
    );
  });

  const sizeLevel = levelOf(status.sizeIssues);

  return (
    <div className="stack-lg">
      <div className="entry-board">
        {pool}
        {zones}
      </div>

      {selectedMember && (
        <div className="entry-selbar" role="status">
          <span>
            已選取 <b>{selectedMember.name}</b>：點選項目框即可加入{hasReserve && '；排候補請先展開候補名單再點選'}
          </span>
          <button className="btn btn-sm" onClick={() => setSelected(null)}>
            取消選取
          </button>
        </div>
      )}

      <section className="card check-card">
        <div className="check-head">
          <h2>報名檢核</h2>
          <GenderLegend />
        </div>
        <ul className="check-rows">
          <CheckRow
            label="隊伍人數"
            male={male}
            female={female}
            max={settings.team_max_size}
            min={settings.team_min_size}
            level={sizeLevel}
            note={
              status.sizeIssues.map((i) => i.message).join('；') ||
              `符合規定（${settings.team_min_size}–${settings.team_max_size} 人）`
            }
          />
          {status.events.map((s) => (
            <CheckRow
              key={s.event.id}
              label={s.event.name}
              male={s.entries.length - s.female}
              female={s.female}
              max={s.event.max_per_team}
              min={s.event.min_per_team}
              level={s.level}
              note={s.issues.map((i) => i.message).join('；') || '人數已達標'}
            />
          ))}
        </ul>
        <IssueList issues={status.loadIssues} />
        <p className="muted small">
          每人最多報名 {settings.max_events_per_member} 項。健力比賽改以公司為單位報名，將另行開放。
        </p>
      </section>
    </div>
  );
}
