import { describe, expect, it } from 'vitest';
import {
  checkAddEntry,
  checkPlaceReserve,
  checkPlaceSquadReserve,
  checkAddMembers,
  checkAddSquadMember,
  checkSubmitSquad,
  evaluateSquad,
  evaluateEvent,
  evaluateTeam,
  isMergedTeam,
  registrationOpen,
  insertReserve,
  reservesOf,
} from './rules';
import type { EventEntry, EventReserve, Gender, Member, OrgSquad, Settings, SportEvent } from './types';

const settings: Settings = {
  event_title: '測試運動會',
  event_date: null,
  venue: null,
  registration_open: true,
  registration_deadline: null,
  total_team_target: 24,
  team_min_size: 4,
  team_max_size: 6,
  max_events_per_member: 2,
};

const relay: SportEvent = {
  id: 'fun1',
  name: '毛毛蟲大隊接力',
  category: 'fun',
  description: '',
  min_per_team: 3,
  max_per_team: 3,
  min_female: 1,
  max_reserve: 2,
  sort_order: 1,
  rules: '',
  video_url: '',
};

const optional: SportEvent = { ...relay, id: 'opt', name: '選填項目', min_per_team: 0, max_per_team: 2, min_female: 1, sort_order: 2 };

function member(id: string, gender: Gender): Member {
  return { id, team_id: 't1', org_id: 'o1', name: `隊員${id}`, gender, diet: 'meat', private: null };
}

const entry = (event_id: string, member_id: string): EventEntry => ({ event_id, member_id });

describe('registrationOpen', () => {
  it('開關關閉時視為截止', () => {
    expect(registrationOpen({ registration_open: false, registration_deadline: null })).toBe(false);
  });
  it('超過截止時間視為截止', () => {
    const s = { registration_open: true, registration_deadline: '2026-01-01T00:00:00Z' };
    expect(registrationOpen(s, new Date('2025-12-31T23:59:00Z'))).toBe(true);
    expect(registrationOpen(s, new Date('2026-01-01T00:00:00Z'))).toBe(false);
  });
});

describe('evaluateEvent', () => {
  const members = [member('a', 'M'), member('b', 'M'), member('c', 'F')];
  const byId = new Map(members.map((m) => [m.id, m]));

  it('人數與女性人數皆符合時為完成', () => {
    const s = evaluateEvent(relay, [entry('fun1', 'a'), entry('fun1', 'b'), entry('fun1', 'c')], byId);
    expect(s.level).toBe('complete');
    expect(s.female).toBe(1);
  });

  it('女性不足時為未完成', () => {
    const s = evaluateEvent(relay, [entry('fun1', 'a'), entry('fun1', 'b')], byId);
    expect(s.level).toBe('incomplete');
    expect(s.issues.map((i) => i.message).join()).toContain('女性至少 1 人');
  });

  it('選填項目沒人報名時視為完成，有人報名才檢查女性人數', () => {
    expect(evaluateEvent(optional, [], byId).level).toBe('complete');
    expect(evaluateEvent(optional, [entry('opt', 'a')], byId).level).toBe('incomplete');
  });
});

describe('evaluateTeam', () => {
  it('隊員超過每人項目上限時為錯誤', () => {
    const members = [member('a', 'M'), member('b', 'F'), member('c', 'F'), member('d', 'M')];
    const entries = [entry('fun1', 'a'), entry('opt', 'a'), entry('x', 'a')];
    const s = evaluateTeam(settings, [relay, optional], members, entries);
    expect(s.level).toBe('error');
    expect(s.issues.some((i) => i.message.includes('超過每人上限'))).toBe(true);
  });

  it('人數不足下限時為未完成', () => {
    const s = evaluateTeam(settings, [], [member('a', 'M')], []);
    expect(s.level).toBe('incomplete');
    expect(s.sizeIssues).toHaveLength(1);
  });

  it('健力比賽以公司為單位報名，不列入隊伍檢核', () => {
    const pl: SportEvent = { ...relay, id: 'pl', name: '健力比賽', category: 'powerlifting', sort_order: 0 };
    const members = [member('a', 'M'), member('b', 'F'), member('c', 'F'), member('d', 'M')];
    const entries = ['a', 'b', 'c'].map((id) => entry('fun1', id));
    const s = evaluateTeam(settings, [pl, relay], members, entries);
    expect(s.events.map((e) => e.event.id)).toEqual(['fun1']);
    expect(s.level).toBe('complete');
  });
});

describe('checkAddEntry', () => {
  const a = member('a', 'M');
  const base = { settings, event: relay, member: a, teamEntries: [], memberEntries: [], isAdmin: false };

  it('可正常報名', () => {
    expect(checkAddEntry(base)).toBeNull();
  });
  it('項目額滿時拒絕', () => {
    const full = [entry('fun1', 'x'), entry('fun1', 'y'), entry('fun1', 'z')];
    expect(checkAddEntry({ ...base, teamEntries: full })).toContain('每隊最多');
  });
  it('個人項目數達上限時拒絕', () => {
    expect(checkAddEntry({ ...base, memberEntries: [entry('p', 'a'), entry('q', 'a')] })).toContain('每人最多');
  });
  it('截止後一般單位不可報名，管理員可以', () => {
    const closed = { ...settings, registration_open: false };
    expect(checkAddEntry({ ...base, settings: closed })).toContain('截止');
    expect(checkAddEntry({ ...base, settings: closed, isAdmin: true })).toBeNull();
  });
});

describe('checkAddMembers', () => {
  it('超過隊伍人數上限時拒絕', () => {
    expect(checkAddMembers(settings, 5, 1, false)).toBeNull();
    expect(checkAddMembers(settings, 5, 2, false)).toContain('上限');
  });
});

describe('聯隊', () => {
  it('參與公司超過 1 家即為聯隊', () => {
    expect(isMergedTeam({ org_ids: ['A'] })).toBe(false);
    expect(isMergedTeam({ org_ids: [] })).toBe(false);
    expect(isMergedTeam({ org_ids: ['A', 'C', 'D'] })).toBe(true);
  });
});

describe('公司組隊（健力）', () => {
  const pl: SportEvent = {
    ...relay,
    id: 'pl',
    name: '健力比賽',
    category: 'powerlifting',
    min_per_team: 4,
    max_per_team: 4,
    min_female: 2,
  };
  const squad = (id: string, member_ids: string[], submitted = false, reserve_ids: string[] = []): OrgSquad => ({
    id,
    org_id: 'o1',
    event_id: 'pl',
    submitted_at: submitted ? '2027-01-01T00:00:00Z' : null,
    created_at: '2027-01-01T00:00:00Z',
    member_ids,
    reserve_ids,
  });

  it('健力不能以隊伍報名', () => {
    const msg = checkAddEntry({ settings, event: pl, member: member('a', 'M'), teamEntries: [], memberEntries: [], isAdmin: false });
    expect(msg).toContain('改以公司為單位');
  });

  it('健力報名不計入每人項目數', () => {
    const members = [member('a', 'M'), member('b', 'F'), member('c', 'F'), member('d', 'M')];
    const entries = [entry('fun1', 'a'), entry('opt', 'a'), entry('pl', 'a')];
    const s = evaluateTeam(settings, [relay, optional, pl], members, entries);
    expect(s.loadIssues).toEqual([]);
  });

  it('送出前檢查人數與女性下限', () => {
    expect(checkSubmitSquad(pl, ['M', 'M', 'F'])).toContain('每隊需 4 人（目前 3 人）');
    expect(checkSubmitSquad(pl, ['M', 'M', 'M', 'F'])).toContain('女性至少 2 人');
    expect(checkSubmitSquad(pl, ['M', 'M', 'F', 'F'])).toBeNull();
    expect(evaluateSquad(pl, ['M', 'F']).issues.map((i) => i.message)).toEqual([
      '尚缺 2 人（每隊 4 人）',
      '女性至少 2 人（目前 1 人）',
    ]);
  });

  it('一人只能一隊、已送出不可調整、不超過上限', () => {
    const a = { id: 'a', name: '隊員a' };
    const base = { settings, event: pl, member: a, isAdmin: false };
    const s1 = squad('s1', []);
    const s2 = squad('s2', ['a']);
    expect(checkAddSquadMember({ ...base, squad: s1, eventSquads: [s1, s2] })).toContain('每人只能參加一隊');
    expect(checkAddSquadMember({ ...base, squad: squad('s3', [], true), eventSquads: [] })).toContain('取消送出');
    expect(checkAddSquadMember({ ...base, squad: squad('s4', ['b', 'c', 'd', 'e']), eventSquads: [] })).toContain('最多 4 人');
    expect(checkAddSquadMember({ ...base, squad: s1, eventSquads: [s1] })).toBeNull();
    // 其他隊的候補也算已參加；自己這一隊的候補可遞補為正式
    const s5 = squad('s5', [], false, ['a']);
    expect(checkAddSquadMember({ ...base, squad: s1, eventSquads: [s1, s5] })).toContain('每人只能參加一隊');
    expect(checkAddSquadMember({ ...base, squad: s5, eventSquads: [s1, s5] })).toBeNull();
  });

  it('健力候補：上限、一人一隊、已送出仍可調整候補但不能動正式選手', () => {
    const a = { id: 'a', name: '隊員a' };
    const base = { settings, event: pl, member: a, isAdmin: false }; // max_reserve = 2
    const check = (sq: OrgSquad, others: OrgSquad[] = [], isAdmin = false) =>
      checkPlaceSquadReserve({ ...base, isAdmin, squad: sq, eventSquads: [sq, ...others] });
    expect(check(squad('s1', [], false, ['b']))).toBeNull();
    expect(check(squad('s1', [], false, ['b', 'c']))).toContain('候補最多 2 人');
    expect(check(squad('s1', [], false, ['b', 'c', 'a']))).toBeNull(); // 已在名單中 = 調整順序
    expect(check(squad('s1', []), [squad('s2', ['a'])])).toContain('每人只能參加一隊');
    expect(check(squad('s1', []), [squad('s2', [], false, ['a'])])).toContain('每人只能參加一隊');
    expect(check(squad('s1', ['a']))).toBeNull(); // 正式改為候補
    expect(check(squad('s1', ['b'], true))).toBeNull();
    expect(check(squad('s1', ['a'], true))).toContain('取消送出');
    expect(check(squad('s1', ['a'], true), [], true)).toBeNull();
    const closed = { ...settings, registration_open: false };
    expect(checkPlaceSquadReserve({ ...base, settings: closed, squad: squad('s1', []), eventSquads: [] })).toContain('截止');
    expect(
      checkPlaceSquadReserve({ ...base, event: { ...pl, max_reserve: 0 }, squad: squad('s1', []), eventSquads: [] }),
    ).toContain('不開放候補');
  });
});

describe('候補人員名單', () => {
  const waiting = (ids: string[], eventId = 'fun1'): EventReserve[] =>
    ids.map((member_id, i) => ({ event_id: eventId, member_id, sort_order: i + 1 }));
  const names = (list: EventReserve[], eventId = 'fun1') => reservesOf(list, eventId).map((r) => r.member_id);

  it('依 sort_order 排列順位，數字不連續也沒關係', () => {
    const list: EventReserve[] = [
      { event_id: 'fun1', member_id: 'c', sort_order: 7 },
      { event_id: 'fun1', member_id: 'a', sort_order: 1 },
      { event_id: 'opt', member_id: 'x', sort_order: 1 },
      { event_id: 'fun1', member_id: 'b', sort_order: 3 },
    ];
    expect(names(list)).toEqual(['a', 'b', 'c']);
  });

  it('預設排最後；可插入指定順位；超過人數接在最後，不留空位', () => {
    const base = waiting(['a', 'b']);
    expect(names(insertReserve(base, 'fun1', 'c', null))).toEqual(['a', 'b', 'c']);
    expect(names(insertReserve(base, 'fun1', 'c', 1))).toEqual(['c', 'a', 'b']);
    expect(names(insertReserve(base, 'fun1', 'c', 9))).toEqual(['a', 'b', 'c']);
    expect(insertReserve([], 'fun1', 'a', 5)).toEqual(waiting(['a']));
  });

  it('已在名單中的人往前、往後移動都是「移到第 N 位」，其他項目不受影響', () => {
    const base = [...waiting(['a', 'b', 'c', 'd']), ...waiting(['x'], 'opt')];
    expect(names(insertReserve(base, 'fun1', 'd', 2))).toEqual(['a', 'd', 'b', 'c']);
    const moved = insertReserve(base, 'fun1', 'a', 3);
    expect(names(moved)).toEqual(['b', 'c', 'a', 'd']);
    expect(names(moved, 'opt')).toEqual(['x']);
  });

  it('候補上限：額滿不可再加入，但已在名單中的人可調整順序；0 = 不開放', () => {
    const args = { settings, event: relay, member: { id: 'c' }, isAdmin: false };
    expect(checkPlaceReserve({ ...args, teamReserves: waiting(['a']) })).toBeNull();
    expect(checkPlaceReserve({ ...args, teamReserves: waiting(['a', 'b']) })).toContain('候補最多 2 人');
    expect(checkPlaceReserve({ ...args, teamReserves: waiting(['a', 'b', 'c']) })).toBeNull();
    expect(checkPlaceReserve({ ...args, event: { ...relay, max_reserve: 0 }, teamReserves: [] })).toContain('不開放候補');
    expect(checkPlaceReserve({ ...args, event: { ...relay, category: 'powerlifting' }, teamReserves: [] })).toContain('以公司為單位');
  });

  it('截止後只有管理員能調整候補', () => {
    const args = { settings: { ...settings, registration_open: false }, event: relay, member: { id: 'c' }, teamReserves: [] };
    expect(checkPlaceReserve({ ...args, isAdmin: false })).toContain('截止');
    expect(checkPlaceReserve({ ...args, isAdmin: true })).toBeNull();
  });
});
