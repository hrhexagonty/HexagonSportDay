-- =====================================================================
-- 樣衣寄送可填多位收件人（樣衣可能要寄到不同地點）
-- - org_addresses.sample_recipients：jsonb 陣列，依填寫順序，最多 20 位；每位為
--   { address 寄送地址, same 同接駁車接送地址, name 姓名, phone 電話 }，未填為 null
-- - 每位一支電話（數字、空格與 + - ( ) #，6–30 字）；整位都沒填的會自動略過
-- - 原本的 sample_address / sample_same / sample_recipient_name / _phone 保留，內容固定等於第 1 位：
--   舊版網頁（使用者還開著的分頁）存檔時只會改到第 1 位，不會清掉其他人
-- - 權限沿用 org_addresses（該公司窗口與管理員可寫、委外廠商唯讀、截止鎖定）
-- 前端對應：src/lib/orgAddress.ts（檢查規則、MAX_SAMPLE_RECIPIENTS）、src/lib/types.ts 的 SampleRecipient
-- =====================================================================

alter table public.org_addresses
  add column sample_recipients jsonb not null default '[]';

-- 整理並檢查收件人清單：去除空白、空字串存 null、「同接駁車接送地址」時清空地址、略過整位空白的
create or replace function public.clean_sample_recipients(p_list jsonb) returns jsonb
language plpgsql immutable set search_path = public as $$
declare
  v_item jsonb;
  v_no int;
  v_out jsonb := '[]';
  v_same boolean;
  v_address text;
  v_name text;
  v_phone text;
begin
  if p_list is null or jsonb_typeof(p_list) <> 'array' then
    raise exception '樣衣收件人資料格式錯誤' using errcode = 'P0001';
  end if;
  if jsonb_array_length(p_list) > 20 then
    raise exception '樣衣收件人最多 20 位' using errcode = 'P0001';
  end if;
  for v_item, v_no in select t.value, t.ord from jsonb_array_elements(p_list) with ordinality as t (value, ord) order by t.ord loop
    if jsonb_typeof(v_item) <> 'object' then
      raise exception '樣衣收件人資料格式錯誤' using errcode = 'P0001';
    end if;
    v_same := coalesce(v_item -> 'same' = 'true'::jsonb, false);
    v_address := case when v_same then null else nullif(btrim(v_item ->> 'address'), '') end;
    v_name := nullif(btrim(v_item ->> 'name'), '');
    v_phone := nullif(btrim(v_item ->> 'phone'), '');
    if char_length(v_address) > 200 then
      raise exception '第 % 位收件人的樣衣寄送地址不可超過 200 字', v_no using errcode = 'P0001';
    end if;
    if char_length(v_name) > 50 then
      raise exception '第 % 位收件人姓名不可超過 50 字', v_no using errcode = 'P0001';
    end if;
    if v_phone !~ '^[0-9+()# -]{6,30}$' then
      raise exception '第 % 位收件人電話只能填一支，可用數字、空格與 + - ( ) #，6–30 字', v_no using errcode = 'P0001';
    end if;
    if v_same or v_address is not null or v_name is not null or v_phone is not null then
      v_out := v_out || jsonb_build_array(
        jsonb_build_object('address', v_address, 'same', v_same, 'name', v_name, 'phone', v_phone)
      );
    end if;
  end loop;
  return v_out;
end $$;

-- 既有資料：原本的一位收件人成為第 1 位。暫停觸發器，避免改動「最後更新」時間或被報名截止擋下
alter table public.org_addresses disable trigger user;
update public.org_addresses
   set sample_recipients = public.clean_sample_recipients(jsonb_build_array(jsonb_build_object(
         'address', sample_address, 'same', sample_same, 'name', sample_recipient_name, 'phone', sample_recipient_phone)))
 where org_id is not null;
alter table public.org_addresses enable trigger user;

-- 去除前後空白、空字串存 null；整理收件人清單並與舊欄位同步
create or replace function public.org_addresses_before_write() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  v_legacy boolean; -- 這次寫入來自舊版網頁：只改了舊欄位，沒有改收件人清單
  v_first jsonb;
begin
  if tg_op = 'UPDATE' and new.org_id <> old.org_id then
    raise exception '不可變更地址所屬公司' using errcode = 'P0001';
  end if;
  new.shuttle_address := nullif(btrim(new.shuttle_address), '');
  new.shuttle_leader_name := nullif(btrim(new.shuttle_leader_name), '');
  new.shuttle_leader_phone := nullif(btrim(new.shuttle_leader_phone), '');

  if tg_op = 'INSERT' then
    v_legacy := new.sample_recipients = '[]'::jsonb;
  else
    v_legacy := new.sample_recipients is not distinct from old.sample_recipients
      and (new.sample_address, new.sample_same, new.sample_recipient_name, new.sample_recipient_phone)
          is distinct from (old.sample_address, old.sample_same, old.sample_recipient_name, old.sample_recipient_phone);
  end if;
  if v_legacy then
    new.sample_recipients := jsonb_build_array(jsonb_build_object(
      'address', new.sample_address, 'same', new.sample_same, 'name', new.sample_recipient_name, 'phone', new.sample_recipient_phone
    )) || (new.sample_recipients - 0);
  end if;

  new.sample_recipients := public.clean_sample_recipients(new.sample_recipients);
  v_first := new.sample_recipients -> 0;
  new.sample_address := v_first ->> 'address';
  new.sample_same := coalesce((v_first ->> 'same')::boolean, false);
  new.sample_recipient_name := v_first ->> 'name';
  new.sample_recipient_phone := v_first ->> 'phone';
  new.updated_at := now();
  return new;
end $$;

-- 活動結束後清除個資（僅管理員）：隊員個資，以及車長、所有樣衣收件人的姓名與電話（地址保留）；回傳清除的隊員筆數
create or replace function public.purge_private_data() returns int
language plpgsql security definer set search_path = public as $$
declare
  v_count int;
begin
  if not public.is_admin() then
    raise exception '權限不足' using errcode = 'P0001';
  end if;
  delete from member_private where member_id is not null;
  get diagnostics v_count = row_count;
  -- 舊欄位（第 1 位收件人）由 org_addresses_before_write 同步清除
  update org_addresses a
     set shuttle_leader_name = null, shuttle_leader_phone = null,
         sample_recipients = coalesce((
           select jsonb_agg(t.value || '{"name": null, "phone": null}'::jsonb order by t.ord)
             from jsonb_array_elements(a.sample_recipients) with ordinality as t (value, ord)
         ), '[]'::jsonb)
   where a.shuttle_leader_name is not null or a.shuttle_leader_phone is not null or a.sample_recipients <> '[]'::jsonb;
  return v_count;
end $$;

-- 只供資料庫內部使用
revoke execute on function public.clean_sample_recipients(jsonb) from public, anon, authenticated;
