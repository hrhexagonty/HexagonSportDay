-- 項目報名新增「候補人員名單」
-- 1. events.max_reserve：每隊候補人數上限（0 = 不開放候補），由後台「競賽項目設定」調整
-- 2. event_reserves：各隊各項目的候補名單，依 sort_order 排序（候補 1、候補 2…）
--    另存一張表，不與 event_entries 混用：正式名單的人數、上限、匯出都不受影響
-- 3. 同一項目一個人只能是「正式」或「候補」：排進候補會自動移出正式名單，排進正式名單會自動移出候補
-- 候補不計入「每人最多 N 項」；排進正式名單時才由 event_entries 的 trigger 檢查

-- ---------------------------------------------------------------------
-- 候補人數上限
-- ---------------------------------------------------------------------
alter table public.events
  add column max_reserve int not null default 0 check (max_reserve >= 0);

-- 注意：src/lib/api/demoSeed.ts 的 DEMO_EVENTS 為同一份資料，修改時需同步
update public.events set max_reserve = 10 where id in ('fun1', 'fun4'); -- 同心鼓顛球、毛毛蟲大隊接力
update public.events set max_reserve = 15 where id in ('fun2', 'fun3'); -- 四關障礙接力、嗨ROX競賽

-- ---------------------------------------------------------------------
-- 候補名單；同 event_entries 不存 team_id，隊伍一律經由 members 推得
-- ---------------------------------------------------------------------
create table public.event_reserves (
  event_id text not null references public.events (id) on delete cascade,
  member_id uuid not null references public.members (id) on delete cascade,
  -- 同隊同項目內的先後順序；移除中間的人後數字可能不連續，顯示時一律依排序重新編號
  sort_order int not null,
  created_at timestamptz not null default now(),
  primary key (event_id, member_id)
);
create index event_reserves_member_id_idx on public.event_reserves (member_id);

create trigger event_reserves_guard_open before insert or update or delete on public.event_reserves
  for each row execute function public.guard_registration_open();

-- 排進候補，或調整候補順序
-- p_position：排在第幾位（1 起算）；null 或超過目前人數 = 排在最後。中間不會留空位，後面的人依序往後移
create or replace function public.place_reserve(p_event_id text, p_member_id uuid, p_position int default null)
returns void
language plpgsql security definer set search_path = public as $$
declare
  v_event events%rowtype;
  v_team_id uuid;
  v_ids uuid[]; -- 目前的候補順序（不含這位隊員）
  v_n int;
  v_pos int;
begin
  select team_id into v_team_id from members where id = p_member_id;
  if v_team_id is null or not public.can_access_team(v_team_id) then
    raise exception '找不到隊員或無權限' using errcode = 'P0001';
  end if;
  -- 與 event_entries_before_write 共用同一把隊伍鎖，避免並行寫入超額或順序錯亂
  perform pg_advisory_xact_lock(hashtext('team:' || v_team_id::text));

  select * into v_event from events where id = p_event_id;
  if not found then
    raise exception '找不到項目' using errcode = 'P0001';
  end if;
  if v_event.category = 'powerlifting' then
    raise exception '「%」改以公司為單位組隊，請至「我的公司」報名', v_event.name using errcode = 'P0001';
  end if;

  v_ids := array(
    select r.member_id
      from event_reserves r join members m on m.id = r.member_id
     where r.event_id = p_event_id and m.team_id = v_team_id and r.member_id <> p_member_id
     order by r.sort_order, r.created_at, r.member_id
  );
  v_n := cardinality(v_ids);

  -- 已在候補名單中的人只是換順序，不受上限影響（例如上限事後被調低）
  if not exists (select 1 from event_reserves where event_id = p_event_id and member_id = p_member_id)
     and v_n >= v_event.max_reserve then
    if v_event.max_reserve = 0 then
      raise exception '「%」不開放候補', v_event.name using errcode = 'P0001';
    end if;
    raise exception '「%」候補最多 % 人', v_event.name, v_event.max_reserve using errcode = 'P0001';
  end if;

  v_pos := least(greatest(coalesce(p_position, v_n + 1), 1), v_n + 1);
  v_ids := v_ids[1:v_pos - 1] || p_member_id || v_ids[v_pos:];

  delete from event_entries where event_id = p_event_id and member_id = p_member_id;
  insert into event_reserves (event_id, member_id, sort_order)
  select p_event_id, t.id, t.ord from unnest(v_ids) with ordinality as t (id, ord)
  on conflict (event_id, member_id) do update set sort_order = excluded.sort_order
    where event_reserves.sort_order is distinct from excluded.sort_order;
end $$;

-- 排進正式名單後自動移出同一項目的候補（候補遞補為正式時同一個交易完成）
create or replace function public.event_entries_after_insert() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  delete from event_reserves where event_id = new.event_id and member_id = new.member_id;
  return null;
end $$;

create trigger event_entries_after_insert after insert on public.event_entries
  for each row execute function public.event_entries_after_insert();

-- ---------------------------------------------------------------------
-- RLS 與權限：新增 / 調整順序只能經由 place_reserve()，才能保證上限與順序
-- ---------------------------------------------------------------------
alter table public.event_reserves enable row level security;

create policy event_reserves_read on public.event_reserves for select
  using (exists (select 1 from public.members m where m.id = member_id and public.can_access_team(m.team_id)));
create policy event_reserves_vendor_read on public.event_reserves for select using ((select public.is_vendor()));
create policy event_reserves_delete on public.event_reserves for delete
  using (exists (select 1 from public.members m where m.id = member_id and public.can_access_team(m.team_id)));

revoke all on public.event_reserves from anon, authenticated;
grant select, delete on public.event_reserves to authenticated;

revoke execute on function public.place_reserve(text, uuid, int), public.event_entries_after_insert() from public, anon, authenticated;
grant execute on function public.place_reserve(text, uuid, int) to authenticated;
