// 候補人員名單：放在項目框 / 健力隊伍區塊下方的收合區，展開後才接受拖放，依順位編號顯示
// 用於隊伍頁「項目報名」與「我的公司」健力組隊；拖曳狀態由外層頁面管理，這裡只負責顯示與回報事件
// 位在可放置的外框之內，所有拖放與點擊都要停止冒泡，以免同時觸發外框的「加入正式名單」
import type { DragEvent } from 'react';
import type { Gender } from '../lib/types';
import { Figure, GhostFigure } from './Figure';

/** 候補上限不超過此數時，以空白人偶框顯示剩餘名額 */
const MAX_GHOSTS = 24;

export function ReservePanel({
  id,
  max,
  members,
  open,
  onToggle,
  editable,
  active,
  clickable,
  reason,
  over,
  titleOf,
  isSelected,
  onSelect,
  onDragStart,
  onDragEnd,
  onZoneOver,
  onZoneLeave,
  onDrop,
  onPlaceSelected,
  onRemove,
}: {
  /** 所屬項目或隊伍的代碼；放置區代碼為 `${id}:reserve`、候補順位為 `${id}:reserve:${索引}` */
  id: string;
  max: number;
  /** 依順位排列 */
  members: { id: string; name: string; gender: Gender }[];
  open: boolean;
  onToggle: () => void;
  editable: boolean;
  /** 正在拖曳人偶或已選取人偶 */
  active: boolean;
  /** 已選取人偶，點候補區即可排入 */
  clickable: boolean;
  /** 目前的人不能排入候補的原因 */
  reason: string | null;
  /** 拖曳經過的放置區代碼 */
  over: string | null;
  titleOf: (memberId: string) => string;
  isSelected: (memberId: string) => boolean;
  onSelect: (memberId: string) => void;
  onDragStart: (e: DragEvent, memberId: string) => void;
  onDragEnd: () => void;
  /** 經過放置區；zone 為 null 代表收合中、不可放置 */
  onZoneOver: (e: DragEvent, zone: string | null) => void;
  onZoneLeave: (e: DragEvent, zone: string) => void;
  /** 放開：position 為第幾位（1 起算），null = 排在最後 */
  onDrop: (e: DragEvent, position: number | null) => void;
  onPlaceSelected: () => void;
  onRemove: (memberId: string) => void;
}) {
  // 上限為 0 = 不開放；上限事後改為 0 時，已排入的人仍要看得到、移得掉
  if (max === 0 && members.length === 0) return null;
  const zone = `${id}:reserve`;
  const blocked = open && active ? reason : null;
  const ghosts = max <= MAX_GHOSTS ? Math.max(0, max - members.length) : 0;
  const cls = [
    'reserve',
    open && 'is-open',
    open && active && (blocked ? 'is-blocked' : 'is-target'),
    // 比對整段代碼，避免 id 為彼此前綴時誤判
    (over === zone || over?.startsWith(`${zone}:`)) && 'is-over',
    open && clickable && 'is-clickable',
  ]
    .filter(Boolean)
    .join(' ');

  return (
    <div
      className={cls}
      onDragOver={(e) => {
        e.stopPropagation();
        onZoneOver(e, open ? zone : null);
      }}
      onDragLeave={(e) => onZoneLeave(e, zone)}
      onDrop={(e) => {
        e.stopPropagation();
        onDrop(e, null);
      }}
      onClick={(e) => {
        e.stopPropagation();
        if (open && clickable) onPlaceSelected();
      }}
    >
      <button
        type="button"
        className="reserve-toggle"
        aria-expanded={open}
        aria-controls={`reserve-${id}`}
        onClick={(e) => {
          e.stopPropagation();
          onToggle();
        }}
      >
        <span>候補人員名單</span>
        <span className="reserve-count">
          <b>{members.length}</b> / {max}
        </span>
        <span className="reserve-caret" aria-hidden>
          ▾
        </span>
      </button>
      {open && (
        <div id={`reserve-${id}`} className="reserve-body">
          {editable && (
            <p className={`small reserve-hint ${blocked ? 'entry-zone-reason' : 'muted'}`}>
              {blocked ?? '依順序遞補：新加入的排在最後，拖到其他候補身上可插入該順位。'}
            </p>
          )}
          <ol className="reserve-list">
            {members.map((m, i) => {
              const slot = `${zone}:${i}`;
              return (
                <li
                  key={m.id}
                  className={`reserve-slot ${over === slot ? 'is-over' : ''}`}
                  onDragOver={(e) => {
                    e.stopPropagation();
                    onZoneOver(e, slot);
                  }}
                  onDragLeave={(e) => onZoneLeave(e, slot)}
                  onDrop={(e) => {
                    e.stopPropagation();
                    onDrop(e, i + 1);
                  }}
                >
                  <span className="reserve-no">{i + 1}</span>
                  <Figure
                    member={m}
                    title={titleOf(m.id)}
                    selected={isSelected(m.id)}
                    onSelect={editable ? () => onSelect(m.id) : undefined}
                    onDragStart={editable ? (e) => onDragStart(e, m.id) : undefined}
                    onDragEnd={onDragEnd}
                    onRemove={editable ? () => onRemove(m.id) : undefined}
                    removeLabel={`把 ${m.name} 移出候補`}
                  />
                </li>
              );
            })}
            {Array.from({ length: ghosts }, (_, k) => (
              <li
                key={`ghost-${k}`}
                // 拖到候補區空白處時，標出實際會排入的下一個順位
                className={`reserve-slot ${k === 0 && over === zone && !blocked ? 'is-over' : ''}`}
                aria-hidden
              >
                <span className="reserve-no">{members.length + k + 1}</span>
                <GhostFigure />
              </li>
            ))}
          </ol>
        </div>
      )}
    </div>
  );
}
