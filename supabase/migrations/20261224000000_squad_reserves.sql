-- 健力（公司組隊）也可設定候補人員
-- 1. events.max_reserve：健力比賽設為 5（每支公司隊伍最多 5 位候補），同樣由後台「競賽項目設定」調整
-- 2. org_squad_reserves：各隊的候補名單，依 sort_order 排序；另存一張表，正式名單的人數與女性下限檢查不受影響
-- 3. 一人只能參加一隊（正式與候補合計）；同一隊內排進候補會自動移出正式名單，加入正式名單會自動移出候補
-- 4. 候補不影響是否成隊，因此已送出的隊伍在報名截止前仍可調整候補；正式名單照舊需先取消送出

-- 注意：src/lib/api/demoSeed.ts 的 DEMO_EVENTS 為同一份資料，修改時需同步
update public.events set max_reserve = 5 where category = 'powerlifting';

create table public.org_squad_reserves (
  squad_id uuid not null,
  -- 與隊伍相同，用來保證同一項目一人只能在一隊候補
  event_id text not null,
  member_id uuid not null references public.members (id) on delete cascade,
  -- 移除中間的人後數字可能不連續，顯示時一律依排序重新編號
  sort_order int not null,
  created_at timestamptz not null default now(),
  primary key (squad_id, member_id),
  unique (event_id, member_id),
  foreign key (squad_id, event_id) references public.org_squads (id, event_id) on delete cascade
);
create index org_squad_reserves_member_id_idx on public.org_squad_reserves (member_id);

create trigger org_squad_reserves_guard_open before insert or update or delete on public.org_squad_reserves
  for each row execute function public.guard_registration_open();

-- 排進某隊的候補，或調整候補順序
-- p_position：排在第幾位（1 起算）；null 或超過目前人數 = 排在最後，中間不留空位
create or replace function public.place_squad_reserve(p_squad_id uuid, p_member_id uuid, p_position int default null)
returns void
language plpgsql security definer set search_path = public as $$
declare
  v_squad org_squads%rowtype;
  v_event events%rowtype;
  v_member members%rowtype;
  v_ids uuid[]; -- 目前的候補順序（不含這位同仁）
  v_n int;
  v_pos int;
begin
  -- 鎖的順序與 org_squad_members_before_write 相同（先同仁、再隊伍），避免同一人同時被排進兩隊
  perform pg_advisory_xact_lock(hashtext('squad-member:' || p_member_id::text));
  perform pg_advisory_xact_lock(hashtext('squad:' || p_squad_id::text));

  select * into v_squad from org_squads where id = p_squad_id;
  if not found or not (public.is_admin() or public.is_org_contact(v_squad.org_id)) then
    raise exception '找不到隊伍或無權限' using errcode = 'P0001';
  end if;
  select * into v_member from members where id = p_member_id;
  if not found or v_member.org_id <> v_squad.org_id then
    raise exception '只能選擇同公司的同仁' using errcode = 'P0001';
  end if;
  select * into v_event from events where id = v_squad.event_id;

  if exists (select 1 from org_squad_members
              where event_id = v_squad.event_id and member_id = p_member_id and squad_id <> p_squad_id)
     or exists (select 1 from org_squad_reserves
                 where event_id = v_squad.event_id and member_id = p_member_id and squad_id <> p_squad_id) then
    raise exception '% 已加入其他「%」隊伍（每人只能參加一隊）', v_member.name, v_event.name using errcode = 'P0001';
  end if;

  v_ids := array(
    select r.member_id from org_squad_reserves r
     where r.squad_id = p_squad_id and r.member_id <> p_member_id
     order by r.sort_order, r.created_at, r.member_id
  );
  v_n := cardinality(v_ids);

  -- 已在候補名單中的人只是換順序，不受上限影響（例如上限事後被調低）
  if not exists (select 1 from org_squad_reserves where squad_id = p_squad_id and member_id = p_member_id)
     and v_n >= v_event.max_reserve then
    if v_event.max_reserve = 0 then
      raise exception '「%」不開放候補', v_event.name using errcode = 'P0001';
    end if;
    raise exception '「%」候補最多 % 人', v_event.name, v_event.max_reserve using errcode = 'P0001';
  end if;

  v_pos := least(greatest(coalesce(p_position, v_n + 1), 1), v_n + 1);
  v_ids := v_ids[1:v_pos - 1] || p_member_id || v_ids[v_pos:];

  -- 原本是本隊正式選手時一併移出；隊伍已送出則由 org_squad_members 的 trigger 擋下
  delete from org_squad_members where squad_id = p_squad_id and member_id = p_member_id;
  insert into org_squad_reserves (squad_id, event_id, member_id, sort_order)
  select p_squad_id, v_squad.event_id, t.id, t.ord from unnest(v_ids) with ordinality as t (id, ord)
  on conflict (squad_id, member_id) do update set sort_order = excluded.sort_order
    where org_squad_reserves.sort_order is distinct from excluded.sort_order;
end $$;

-- 正式隊員：內容同 20261120000000，另外加上「不可同時是其他隊的候補」與同仁鎖
create or replace function public.org_squad_members_before_write() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  v_squad org_squads%rowtype;
  v_event events%rowtype;
  v_member members%rowtype;
  v_n int;
begin
  if tg_op = 'UPDATE' then
    raise exception '隊伍成員不可修改，請移除後重新加入' using errcode = 'P0001';
  end if;

  if tg_op = 'DELETE' then
    -- 刪除整支隊伍時（cascade）隊伍已不存在，不需檢查
    select * into v_squad from org_squads where id = old.squad_id;
    if found and v_squad.submitted_at is not null and not public.is_admin() then
      raise exception '此同仁在已送出的隊伍中，請先取消送出再調整' using errcode = 'P0001';
    end if;
    return old;
  end if;

  perform pg_advisory_xact_lock(hashtext('squad-member:' || new.member_id::text));
  perform pg_advisory_xact_lock(hashtext('squad:' || new.squad_id::text));
  select * into v_squad from org_squads where id = new.squad_id;
  if not found then
    raise exception '找不到隊伍' using errcode = 'P0001';
  end if;
  if v_squad.submitted_at is not null then
    raise exception '已送出的隊伍不可調整，請先取消送出' using errcode = 'P0001';
  end if;

  select * into v_member from members where id = new.member_id;
  if not found or v_member.org_id <> v_squad.org_id then
    raise exception '只能選擇同公司的同仁' using errcode = 'P0001';
  end if;

  new.event_id := v_squad.event_id;
  select * into v_event from events where id = v_squad.event_id;
  if exists (select 1 from org_squad_members where squad_id = new.squad_id and member_id = new.member_id) then
    raise exception '% 已在這一隊', v_member.name using errcode = 'P0001';
  end if;
  if exists (select 1 from org_squad_members where event_id = new.event_id and member_id = new.member_id)
     or exists (select 1 from org_squad_reserves
                 where event_id = new.event_id and member_id = new.member_id and squad_id <> new.squad_id) then
    raise exception '% 已加入其他「%」隊伍（每人只能參加一隊）', v_member.name, v_event.name using errcode = 'P0001';
  end if;
  select count(*) into v_n from org_squad_members where squad_id = new.squad_id;
  if v_n >= v_event.max_per_team then
    raise exception '「%」每隊最多 % 人', v_event.name, v_event.max_per_team using errcode = 'P0001';
  end if;
  return new;
end $$;

-- 加入正式名單後自動移出同一隊的候補
create or replace function public.org_squad_members_after_insert() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  delete from org_squad_reserves where squad_id = new.squad_id and member_id = new.member_id;
  return null;
end $$;

create trigger org_squad_members_after_insert after insert on public.org_squad_members
  for each row execute function public.org_squad_members_after_insert();

-- ---------------------------------------------------------------------
-- RLS 與權限：新增 / 調整順序只能經由 place_squad_reserve()，才能保證上限與順序
-- ---------------------------------------------------------------------
alter table public.org_squad_reserves enable row level security;

create policy org_squad_reserves_read on public.org_squad_reserves for select
  using (exists (
    select 1 from public.org_squads s
     where s.id = squad_id and ((select public.is_admin()) or public.is_org_contact(s.org_id))
  ));
create policy org_squad_reserves_vendor_read on public.org_squad_reserves for select using ((select public.is_vendor()));
create policy org_squad_reserves_delete on public.org_squad_reserves for delete
  using (exists (
    select 1 from public.org_squads s
     where s.id = squad_id and ((select public.is_admin()) or public.is_org_contact(s.org_id))
  ));

revoke all on public.org_squad_reserves from anon, authenticated;
grant select, delete on public.org_squad_reserves to authenticated;

revoke execute on function public.place_squad_reserve(uuid, uuid, int), public.org_squad_members_after_insert()
  from public, anon, authenticated;
grant execute on function public.place_squad_reserve(uuid, uuid, int) to authenticated;
