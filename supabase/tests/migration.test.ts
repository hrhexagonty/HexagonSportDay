// 資料庫層測試：以 PGlite（WASM Postgres）實際執行 migration，
// 模擬 Supabase 的 auth.uid() 與 anon / authenticated 角色，驗證 RLS、trigger 與 RPC。
// 修改 supabase/migrations 後請務必執行：npx vitest run supabase/tests
import { PGlite } from '@electric-sql/pglite';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';

const MIGRATIONS = join(process.cwd(), 'supabase', 'migrations');
const db = new PGlite();

const U = {
  admin: '00000000-0000-0000-0000-00000000000a',
  legacy: '00000000-0000-0000-0000-0000000000f1', // 改版前以公司邀請碼綁定的窗口
  a: '00000000-0000-0000-0000-0000000000a1', // 甲公司窗口
  b: '00000000-0000-0000-0000-0000000000b1', // 乙公司窗口（聯隊）
  c: '00000000-0000-0000-0000-0000000000c1', // 丙公司窗口（聯隊）
  d: '00000000-0000-0000-0000-0000000000d1',
  e: '00000000-0000-0000-0000-0000000000e1',
  f: '00000000-0000-0000-0000-0000000000f2', // 戊公司（戊一隊）窗口
  g: '00000000-0000-0000-0000-0000000000f3', // 戊公司（戊二隊）窗口
  h: '00000000-0000-0000-0000-0000000000f4', // 己公司窗口
  v1: '00000000-0000-0000-0000-0000000000e2', // 委外廠商
  v2: '00000000-0000-0000-0000-0000000000e3', // 委外廠商（名額已滿時註冊）
};
const org: Record<string, string> = {};
const team: Record<string, string> = {};

/** 以某使用者身分（authenticated + JWT sub）執行 SQL */
async function as<T = Record<string, unknown>>(user: string, sql: string, params: unknown[] = []) {
  await db.exec('reset role');
  await db.query(`select set_config('request.jwt.claim.sub', $1, false)`, [user]);
  await db.exec('set role authenticated');
  try {
    return await db.query<T>(sql, params);
  } finally {
    await db.exec('reset role');
  }
}

/** 以未登入訪客（anon）身分執行 SQL */
async function asAnon<T = Record<string, unknown>>(sql: string, params: unknown[] = []) {
  await db.exec('reset role');
  await db.query(`select set_config('request.jwt.claim.sub', '', false)`);
  await db.exec('set role anon');
  try {
    return await db.query<T>(sql, params);
  } finally {
    await db.exec('reset role');
  }
}

/** 模擬 Supabase Auth 註冊（signUp 的 options.data 會寫入 raw_user_meta_data） */
const signUp = (id: string, email: string, meta: Record<string, string> = {}) =>
  db.query('insert into auth.users (id, email, raw_user_meta_data) values ($1, $2, $3)', [id, email, JSON.stringify(meta)]);

const codeOf = async (teamName: string, orgName: string) =>
  (
    await db.query<{ invite_code: string }>(
      `select i.invite_code from team_invites i join teams t on t.id = i.team_id join organizations o on o.id = i.org_id
        where t.name = $1 and o.name = $2`,
      [teamName, orgName],
    )
  ).rows[0].invite_code;

const contactsOf = async (user: string) =>
  (
    await db.query<{ team: string; org: string }>(
      `select t.name team, o.name org from team_contacts c join teams t on t.id = c.team_id
         join organizations o on o.id = c.org_id where c.user_id = $1 order by t.name`,
      [user],
    )
  ).rows;

const row = (name: string, gender: 'M' | 'F', id: string) => ({
  name,
  gender,
  national_id: id,
  birthday: '1990-05-12',
  diet: 'meat',
  phone: '0912',
  shirt_size: 'L',
  special_needs: '',
});
const addMembers = (user: string, teamId: string, orgId: string, rows: unknown[]) =>
  as(user, 'select add_members($1, $2, $3)', [teamId, orgId, JSON.stringify(rows)]);
/** 產生通過檢查碼的身分證字號（P 開頭；第 2 碼 1 = 男、2 = 女） */
function twId(gender: 'M' | 'F', seq: number): string {
  const body = `${gender === 'M' ? 1 : 2}${String(seq).padStart(7, '0')}`;
  let sum = 2 + 3 * 9; // P = 23
  [...body].forEach((d, i) => (sum += Number(d) * (8 - i)));
  return `P${body}${(10 - (sum % 10)) % 10}`;
}
const memberId = async (name: string) =>
  (await db.query<{ id: string }>('select id from members where name = $1', [name])).rows[0].id;

beforeAll(async () => {
  // Supabase 環境模擬
  await db.exec(`
    create role anon nologin;
    create role authenticated nologin;
    create schema auth;
    create table auth.users (id uuid primary key, email text, raw_user_meta_data jsonb not null default '{}');
    create function auth.uid() returns uuid language sql stable as
      $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
    grant usage on schema auth to anon, authenticated;
    grant execute on function auth.uid() to anon, authenticated;
    -- 同 Supabase：public schema 新建的資料表 / 函式預設授權 anon、authenticated（實際權限靠 RLS 與 revoke）
    alter default privileges in schema public grant all on tables to anon, authenticated;
    alter default privileges in schema public grant all on functions to anon, authenticated;
    alter default privileges in schema public grant all on sequences to anon, authenticated;
  `);
  const files = readdirSync(MIGRATIONS)
    .filter((x) => x.endsWith('.sql'))
    .sort();
  for (const [i, f] of files.entries()) {
    await db.exec(readFileSync(join(MIGRATIONS, f), 'utf8'));
    if (i === 0) {
      // 改版前（init）的資料：窗口以公司邀請碼綁定公司，公司有一支自組隊伍
      await db.exec(`
        insert into auth.users (id, email) values ('${U.legacy}', 'legacy@x.tw');
        insert into organizations (name, team_quota, invite_code) values ('舊公司', 1, 'OLD00001');
        update profiles set org_id = (select id from organizations where name = '舊公司') where id = '${U.legacy}';
        insert into teams (name) values ('舊隊');
        insert into team_orgs select t.id, o.id from teams t, organizations o where t.name = '舊隊' and o.name = '舊公司';
      `);
    }
    if (f.startsWith('20261224000000')) {
      // 改為多位收件人之前已填寫的公司地址（只有一位收件人）
      await db.exec(`
        alter table org_addresses disable trigger user;
        insert into org_addresses (org_id, sample_address, sample_recipient_name, sample_recipient_phone, updated_at)
          select id, '舊地址', '舊收件人', '0911111111', '2026-12-01T00:00:00Z' from organizations where name = '舊公司';
        alter table org_addresses enable trigger user;
      `);
    }
  }
  await signUp(U.admin, 'admin@x.tw');
  await db.exec(`update profiles set role = 'super_admin' where email = 'admin@x.tw'`);
}, 60_000);

describe('證號驗證函式', () => {
  it('身分證 / 新式居留證檢查碼、舊式居留證格式', async () => {
    const r = await db.query<Record<string, boolean>>(
      `select tw_id_valid('A123456789') a, tw_id_valid('A123456788') b, tw_id_valid('A800000014') c,
              tw_id_valid('AC12345678') d, tw_id_valid('A323456789') e`,
    );
    expect(r.rows[0]).toEqual({ a: true, b: false, c: true, d: true, e: false });
  });
});

describe('既有資料轉換', () => {
  it('原本綁定公司的窗口改為該公司隊伍的窗口，並產生隊伍邀請碼', async () => {
    expect(await contactsOf(U.legacy)).toEqual([{ team: '舊隊', org: '舊公司' }]);
    expect(await codeOf('舊隊', '舊公司')).toMatch(/^[0-9A-F]{8}$/);
    const cols = await db.query<{ column_name: string }>(
      `select column_name from information_schema.columns
        where table_schema = 'public' and table_name in ('organizations', 'profiles')
          and column_name in ('team_quota', 'invite_code', 'org_id')`,
    );
    expect(cols.rows).toEqual([]);
  });

  it('原本的一位樣衣收件人轉為第 1 位，最後更新時間不變', async () => {
    const row = await db.query<{ l: unknown; same_time: boolean }>(
      `select a.sample_recipients l, a.updated_at = '2026-12-01T00:00:00Z' same_time
         from org_addresses a join organizations o on o.id = a.org_id where o.name = '舊公司'`,
    );
    expect(row.rows).toEqual([{ l: [{ address: '舊地址', same: false, name: '舊收件人', phone: '0911111111' }], same_time: true }]);
  });
});

describe('管理員建立公司與隊伍', () => {
  it('公司窗口不能建立隊伍', async () => {
    await expect(as(U.legacy, `select create_team('X隊', null, null, '{}')`)).rejects.toThrow('活動小組');
  });

  it('管理員先建公司、再建隊伍，可建立未分配公司的隊伍；每隊每家公司各一組邀請碼', async () => {
    await as(U.admin, `insert into organizations (name) values ('甲'), ('乙'), ('丙')`);
    for (const r of (await db.query<{ name: string; id: string }>('select name, id from organizations')).rows) org[r.name] = r.id;
    const create = async (name: string, orgIds: string[]) =>
      (await as<{ id: string }>(U.admin, `select create_team($1, null, null, $2) id`, [name, orgIds])).rows[0].id;
    team.a = await create('甲一隊', [org['甲']]);
    team.a2 = await create('甲二隊', [org['甲']]);
    team.merged = await create('乙丙聯隊', []);
    // 拖曳配置：之後才把公司加入隊伍
    await as(U.admin, 'select set_team_orgs($1, $2)', [team.merged, [org['乙'], org['丙']]]);
    team.empty = await create('未分配隊', []);

    const n = await db.query<{ name: string; n: number }>(
      `select t.name, count(i.org_id)::int n from teams t left join team_invites i on i.team_id = t.id group by t.name order by t.name`,
    );
    expect(Object.fromEntries(n.rows.map((r) => [r.name, r.n]))).toEqual({ 甲一隊: 1, 甲二隊: 1, 乙丙聯隊: 2, 未分配隊: 0, 舊隊: 1 });
    expect(await codeOf('乙丙聯隊', '乙')).not.toBe(await codeOf('乙丙聯隊', '丙'));
  });

  it('管理員可自訂邀請碼（需 6–20 位英數大寫、不可重複）', async () => {
    await as(U.admin, `update team_invites set invite_code = 'JIA0001' where team_id = $1`, [team.a]);
    await expect(as(U.admin, `update team_invites set invite_code = 'JIA0001' where team_id = $1`, [team.a2])).rejects.toThrow();
    await expect(as(U.admin, `update team_invites set invite_code = 'ab' where team_id = $1`, [team.a2])).rejects.toThrow();
  });
});

describe('前台註冊與綁定隊伍', () => {
  it('未登入先輸入邀請碼，帶出對應的隊伍與公司；前台取不到隊伍清單與邀請碼', async () => {
    const r = await asAnon<{ team_id: string; team_name: string; org_name: string; is_full: boolean }>(
      'select team_id, team_name, org_name, is_full from lookup_invite($1)',
      [` ${(await codeOf('乙丙聯隊', '丙')).toLowerCase()} `],
    );
    expect(r.rows).toEqual([{ team_id: team.merged, team_name: '乙丙聯隊', org_name: '丙', is_full: false }]);
    // 查錯回傳空結果（前端顯示「邀請碼錯誤」）
    expect((await asAnon('select * from lookup_invite($1)', ['NOPE0000'])).rows).toHaveLength(0);
    await expect(asAnon('select * from team_invites')).rejects.toThrow('permission denied');
    const gone = await db.query<{ a: string | null; b: string | null }>(
      `select to_regprocedure('public.team_options()')::text a, to_regprocedure('public.check_team_invite(uuid, text)')::text b`,
    );
    expect(gone.rows[0]).toEqual({ a: null, b: null });
  });

  it('註冊時依邀請碼綁定隊伍與公司；邀請碼錯誤則整筆註冊失敗', async () => {
    await signUp(U.a, 'a@x.tw', { team_id: team.a, invite_code: 'jia0001' });
    await signUp(U.b, 'b@x.tw', { team_id: team.merged, invite_code: await codeOf('乙丙聯隊', '乙') });
    await signUp(U.c, 'c@x.tw', { team_id: team.merged, invite_code: await codeOf('乙丙聯隊', '丙') });
    expect(await contactsOf(U.a)).toEqual([{ team: '甲一隊', org: '甲' }]);
    expect(await contactsOf(U.b)).toEqual([{ team: '乙丙聯隊', org: '乙' }]);
    expect(await contactsOf(U.c)).toEqual([{ team: '乙丙聯隊', org: '丙' }]);

    await expect(signUp(U.d, 'd@x.tw', { team_id: team.a, invite_code: 'WRONG000' })).rejects.toThrow('邀請碼錯誤');
    const left = await db.query('select 1 from profiles where id = $1', [U.d]);
    expect(left.rows).toHaveLength(0);
  });

  it('窗口人數達上限後無法再綁定，查詢邀請碼時標示已滿', async () => {
    await as(U.admin, 'update teams set contact_limit = 1 where id = $1', [team.a]);
    await expect(signUp(U.d, 'd@x.tw', { team_id: team.a, invite_code: 'JIA0001' })).rejects.toThrow('名額已滿');
    const r = await asAnon<{ is_full: boolean }>('select is_full from lookup_invite($1)', ['JIA0001']);
    expect(r.rows[0].is_full).toBe(true);
  });

  it('同一帳號可再加入其他隊伍；重複加入與管理員綁定被擋', async () => {
    await as(U.a, 'select join_team($1, $2)', [team.a2, await codeOf('甲二隊', '甲')]);
    const mine = await as<{ team_name: string; org_name: string }>(U.a, 'select team_name, org_name from my_teams() order by team_name');
    expect(mine.rows).toEqual([
      { team_name: '甲一隊', org_name: '甲' },
      { team_name: '甲二隊', org_name: '甲' },
    ]);
    await expect(as(U.a, 'select join_team($1, $2)', [team.a2, await codeOf('甲二隊', '甲')])).rejects.toThrow('已是該隊窗口');
    await expect(as(U.admin, 'select join_team($1, $2)', [team.a2, await codeOf('甲二隊', '甲')])).rejects.toThrow('管理員');
  });

  it('管理員解除窗口綁定後釋出名額', async () => {
    await as(U.admin, 'delete from team_contacts where user_id = $1 and team_id = $2', [U.a, team.a]);
    await signUp(U.d, 'd@x.tw', { team_id: team.a, invite_code: 'JIA0001' });
    expect(await contactsOf(U.d)).toEqual([{ team: '甲一隊', org: '甲' }]);
    await as(U.admin, 'update teams set contact_limit = 2 where id = $1', [team.a]);
    await as(U.a, 'select join_team($1, $2)', [team.a, 'JIA0001']);
  });
});

describe('窗口權限', () => {
  it('只看得到自己綁定的隊伍；讀不到邀請碼、公司完整資料與他人的綁定', async () => {
    expect((await as(U.a, 'select name from teams order by name')).rows).toEqual([{ name: '甲一隊' }, { name: '甲二隊' }]);
    expect((await as(U.c, 'select name from teams')).rows).toEqual([{ name: '乙丙聯隊' }]);
    expect((await as(U.a, 'select * from team_invites')).rows).toEqual([]);
    expect((await as(U.a, 'select * from organizations')).rows).toEqual([]);
    expect((await as(U.a, 'select name from org_names()')).rows.length).toBeGreaterThanOrEqual(3);
    expect((await as(U.a, 'select team_id from team_contacts')).rows).toHaveLength(2);
    const del = await as(U.a, 'delete from team_contacts where user_id = $1', [U.d]);
    expect(del.affectedRows).toBe(0);
  });

  it('窗口可改隊長資料，不可改隊名、窗口人數，也不可刪除隊伍', async () => {
    await as(U.a, `update teams set captain_name = '王隊長' where id = $1`, [team.a]);
    await expect(as(U.a, `update teams set name = '改名' where id = $1`, [team.a])).rejects.toThrow('活動小組');
    await expect(as(U.a, 'update teams set contact_limit = 9 where id = $1', [team.a])).rejects.toThrow('活動小組');
    const del = await as(U.a, 'delete from teams where id = $1', [team.a]);
    expect(del.affectedRows).toBe(0);
  });
});

describe('隊員與個資', () => {
  it('各公司窗口只能新增自己公司的隊員', async () => {
    await addMembers(U.b, team.merged, org['乙'], [row('乙一', 'M', 'A123456789'), row('乙二', 'F', 'b200000004')]);
    await addMembers(U.c, team.merged, org['丙'], [row('丙一', 'M', 'A800000014')]);
    await expect(addMembers(U.b, team.merged, org['丙'], [row('假冒', 'F', 'A900000016')])).rejects.toThrow('row-level security');
    await expect(addMembers(U.a, team.merged, org['甲'], [row('甲X', 'F', 'A900000016')])).rejects.toThrow();
  });

  it('證號全活動唯一、檢查碼與性別錯誤被擋，失敗整批回滾', async () => {
    await expect(addMembers(U.a, team.a, org['甲'], [row('甲一', 'M', 'A123456789')])).rejects.toThrow('無法使用');
    await expect(addMembers(U.a, team.a, org['甲'], [row('甲一', 'M', 'A123456788')])).rejects.toThrow('national_id');
    await expect(addMembers(U.a, team.a, org['甲'], [row('甲一', 'F', 'F123456786')])).rejects.toThrow('不符');
    const n = await db.query<{ n: number }>('select count(*)::int n from members where team_id = $1', [team.a]);
    expect(n.rows[0].n).toBe(0);
  });

  it('聯隊其他公司看得到姓名，看不到個資', async () => {
    const r = await as<{ name: string; national_id: string | null }>(
      U.c,
      'select m.name, p.national_id from members m left join member_private p on p.member_id = m.id order by m.name',
    );
    expect(Object.fromEntries(r.rows.map((x) => [x.name, x.national_id]))).toEqual({
      丙一: 'A800000014',
      乙一: null,
      乙二: null,
    });
  });

  it('聯隊其他公司只多看得到用餐習慣，其餘個資仍看不到；非該隊窗口與訪客什麼都看不到', async () => {
    await as(U.admin, `update member_private set diet = 'vegan' where member_id = $1`, [await memberId('乙二')]);
    const diets = await as<{ member_id: string; diet: string }>(U.c, 'select * from member_diets($1)', [team.merged]);
    const byName = new Map<string, string>();
    for (const r of diets.rows) {
      const n = (await db.query<{ name: string }>('select name from members where id = $1', [r.member_id])).rows[0].name;
      byName.set(n, r.diet);
    }
    expect(Object.fromEntries(byName)).toEqual({ 乙一: 'meat', 乙二: 'vegan', 丙一: 'meat' });
    expect(Object.keys(diets.rows[0]).sort()).toEqual(['diet', 'member_id']);
    // 直接查個資表仍只拿到自己公司的隊員
    const own = await as<{ n: number }>(U.c, 'select count(*)::int n from member_private');
    expect(own.rows[0].n).toBe(1);
    // 不是該隊窗口：查不到；不指定隊伍也只回傳自己隊伍的
    expect((await as(U.a, 'select * from member_diets($1)', [team.merged])).rows).toEqual([]);
    expect((await as(U.c, 'select * from member_diets()')).rows).toHaveLength(3);
    await expect(asAnon('select * from member_diets($1)', [team.merged])).rejects.toThrow('permission denied');
  });

  it('同公司但未綁定該隊的窗口看不到隊員', async () => {
    await addMembers(U.a, team.a2, org['甲'], [row('甲二一', 'M', 'C100000003')]);
    expect((await as(U.d, 'select name from members')).rows).toEqual([]);
  });

  it('只能修改 / 刪除自己公司的隊員', async () => {
    const id = await memberId('乙一');
    await expect(as(U.c, 'select update_member($1, $2)', [id, JSON.stringify(row('乙一改', 'M', 'A123456789'))])).rejects.toThrow('無權限');
    await as(U.b, 'select update_member($1, $2)', [id, JSON.stringify(row('乙一改', 'M', 'A123456789'))]);
    const del = await as(U.c, 'delete from members where id = $1', [await memberId('乙二')]);
    expect(del.affectedRows).toBe(0);
  });

  it('只填姓名與性別也能送出，證號、生日、用餐可之後再補；有填仍照常檢查', async () => {
    const blank = { national_id: '', birthday: '', diet: '', phone: '', shirt_size: '', special_needs: '' };
    await addMembers(U.a, team.a2, org['甲'], [{ name: '甲二二', gender: 'F' }, { name: '甲二三', gender: 'M', ...blank }]);
    const priv = async () =>
      (
        await as<{ name: string; national_id: string | null; birthday: string | null; diet: string | null }>(
          U.a,
          `select m.name, p.national_id, p.birthday::text, p.diet from members m join member_private p on p.member_id = m.id
            where m.name in ('甲二二', '甲二三') order by m.name`,
        )
      ).rows;
    // 未填欄位存成 null；兩位都沒填證號也不會觸發 unique
    expect(await priv()).toEqual([
      { name: '甲二三', national_id: null, birthday: null, diet: null },
      { name: '甲二二', national_id: null, birthday: null, diet: null },
    ]);
    // 用餐未填時，聯隊 / 同隊看到的也是 null
    const diets = await as<{ diet: string | null }>(U.a, 'select diet from member_diets($1) where member_id = $2', [
      team.a2,
      await memberId('甲二二'),
    ]);
    expect(diets.rows).toEqual([{ diet: null }]);

    // 之後補資料：證號仍檢查性別一致、全活動唯一，生日不可在未來
    const id = await memberId('甲二二');
    const patch = (data: object) => as(U.a, 'select update_member($1, $2)', [id, JSON.stringify({ name: '甲二二', gender: 'F', ...data })]);
    await expect(patch({ national_id: 'B200000004' })).rejects.toThrow('無法使用');
    await expect(patch({ national_id: twId('M', 901) })).rejects.toThrow('不符');
    await expect(patch({ national_id: 'B200000005' })).rejects.toThrow('national_id');
    await expect(patch({ birthday: '2999-01-01' })).rejects.toThrow('生日');
    await expect(patch({ diet: 'fish' })).rejects.toThrow('diet');
    await patch({ national_id: ` ${twId('F', 901).toLowerCase()} `, birthday: '1991-02-03', diet: 'vegan' });
    expect((await priv())[1]).toEqual({ name: '甲二二', national_id: twId('F', 901), birthday: '1991-02-03', diet: 'vegan' });
    // 也可以改回未填；直接寫入空白證號視為未填
    await patch({ birthday: '1991-02-03' });
    await as(U.a, `update member_private set national_id = '  ', diet = '' where member_id = $1`, [id]);
    expect((await priv())[1]).toEqual({ name: '甲二二', national_id: null, birthday: '1991-02-03', diet: null });
  });
});

describe('項目報名', () => {
  it('聯隊各公司可互相安排選手，每人最多 2 項', async () => {
    const id = await memberId('乙一改');
    await as(U.c, `insert into event_entries (event_id, member_id) values ('fun1', $1)`, [id]);
    await as(U.c, `insert into event_entries (event_id, member_id) values ('fun2', $1)`, [id]);
    await expect(as(U.c, `insert into event_entries (event_id, member_id) values ('fun3', $1)`, [id])).rejects.toThrow('每人最多');
  });

  it('非該隊窗口不能報名', async () => {
    const id = await memberId('乙二');
    await expect(as(U.a, `insert into event_entries (event_id, member_id) values ('fun3', $1)`, [id])).rejects.toThrow(
      'row-level security',
    );
  });
});

describe('截止與管理員操作', () => {
  it('報名截止後窗口不可異動，管理員可以', async () => {
    await as(U.admin, 'update settings set registration_open = false where id = 1');
    await expect(addMembers(U.b, team.merged, org['乙'], [row('乙三', 'F', 'A900000016')])).rejects.toThrow('截止');
    await addMembers(U.admin, team.merged, org['乙'], [row('乙三', 'F', 'A900000016')]);
  });

  it('移除仍有隊員的公司被擋；移除沒有隊員的公司會一併移除其邀請碼與窗口', async () => {
    await expect(as(U.admin, 'select set_team_orgs($1, $2)', [team.merged, [org['丙']]])).rejects.toThrow('仍有隊員');
    await as(U.admin, 'select set_team_orgs($1, $2)', [team.a, []]);
    const r = await db.query<{ n: number; c: number }>(
      `select (select count(*)::int from team_invites where team_id = $1) n, (select count(*)::int from team_contacts where team_id = $1) c`,
      [team.a],
    );
    expect(r.rows[0]).toEqual({ n: 0, c: 0 });
  });

  it('只有管理員能清除個資', async () => {
    await expect(as(U.b, 'select purge_private_data()')).rejects.toThrow('權限不足');
    const r = await as<{ n: number }>(U.admin, 'select purge_private_data() n');
    expect(r.rows[0].n).toBe(7);
  });

  it('刪除公司：隊伍保留，只移除該公司的隊員、邀請碼與窗口', async () => {
    await as(U.admin, `delete from organizations where name = '乙'`);
    const after = await db.query<{ t: number; m: number; i: number }>(
      `select (select count(*)::int from teams where name = '乙丙聯隊') t,
              (select count(*)::int from members where team_id = $1) m,
              (select count(*)::int from team_invites where team_id = $1) i`,
      [team.merged],
    );
    expect(after.rows[0]).toEqual({ t: 1, m: 1, i: 1 });
    expect(await contactsOf(U.b)).toEqual([]);
  });
});

describe('公司組隊（健力）', () => {
  const squad: Record<string, string> = {};
  const ids = async (names: string[]) => Promise.all(names.map(memberId));
  const addTo = (user: string, squadId: string, name: string) =>
    memberId(name).then((id) => as(user, 'insert into org_squad_members (squad_id, member_id) values ($1, $2)', [squadId, id]));
  const submit = (user: string, squadId: string, on: boolean) =>
    as(user, `update org_squads set submitted_at = ${on ? 'now()' : 'null'} where id = $1`, [squadId]);

  beforeAll(async () => {
    await as(U.admin, 'update settings set registration_open = true where id = 1');
    await as(U.admin, `insert into organizations (name) values ('戊'), ('己')`);
    for (const r of (await db.query<{ name: string; id: string }>('select name, id from organizations')).rows) org[r.name] = r.id;
    const create = async (name: string, orgIds: string[]) =>
      (await as<{ id: string }>(U.admin, `select create_team($1, null, null, $2) id`, [name, orgIds])).rows[0].id;
    team.w1 = await create('戊一隊', [org['戊']]);
    team.w2 = await create('戊二隊', [org['戊']]);
    team.j = await create('己隊', [org['己']]);
    await signUp(U.f, 'f@x.tw', { team_id: team.w1, invite_code: await codeOf('戊一隊', '戊') });
    await signUp(U.g, 'g@x.tw', { team_id: team.w2, invite_code: await codeOf('戊二隊', '戊') });
    await signUp(U.h, 'h@x.tw', { team_id: team.j, invite_code: await codeOf('己隊', '己') });
    // 戊公司：一隊 5 男 2 女、二隊 3 男 2 女；己公司 1 女
    let seq = 1;
    const people = (prefix: string, m: number, f: number) => [
      ...Array.from({ length: m }, (_, i) => row(`${prefix}男${i + 1}`, 'M', twId('M', seq++))),
      ...Array.from({ length: f }, (_, i) => row(`${prefix}女${i + 1}`, 'F', twId('F', seq++))),
    ];
    await addMembers(U.f, team.w1, org['戊'], people('戊一', 5, 2));
    await addMembers(U.g, team.w2, org['戊'], people('戊二', 3, 2));
    await addMembers(U.h, team.j, org['己'], people('己', 0, 1));
  });

  it('窗口看得到自己公司各分隊的同仁（只有姓名、性別、分隊），其他公司窗口不行', async () => {
    const r = await as<{ name: string; team_name: string }>(U.f, 'select * from org_roster($1)', [org['戊']]);
    expect(r.rows).toHaveLength(12);
    expect(new Set(r.rows.map((x) => x.team_name))).toEqual(new Set(['戊一隊', '戊二隊']));
    expect(Object.keys(r.rows[0]).sort()).toEqual(['gender', 'member_id', 'name', 'team_id', 'team_name']);
    await expect(as(U.h, 'select * from org_roster($1)', [org['戊']])).rejects.toThrow('無權限');
    // 一般查詢仍只看得到自己綁定隊伍的隊員
    expect((await as(U.f, 'select name from members')).rows).toHaveLength(7);
  });

  it('只有該公司窗口能組隊，且只能為以公司組隊的項目建立', async () => {
    const insert = (user: string, orgName: string, eventId: string) =>
      as<{ id: string }>(user, 'insert into org_squads (org_id, event_id) values ($1, $2) returning id', [org[orgName], eventId]);
    await expect(insert(U.h, '戊', 'powerlifting')).rejects.toThrow('row-level security');
    await expect(insert(U.f, '戊', 'fun1')).rejects.toThrow('不能以公司組隊');
    squad.a = (await insert(U.f, '戊', 'powerlifting')).rows[0].id;
    squad.b = (await insert(U.g, '戊', 'powerlifting')).rows[0].id;
    expect((await as(U.h, 'select id from org_squads')).rows).toEqual([]);
  });

  it('可跨分隊選同公司同仁；不能選他公司、一人只能參加一隊、不超過上限', async () => {
    for (const n of ['戊一男1', '戊一男2', '戊一男3', '戊一男4', '戊一男5', '戊二男1', '戊二男2', '戊二男3', '戊一女1', '戊二女1']) {
      await addTo(U.f, squad.a, n);
    }
    await expect(addTo(U.f, squad.a, '己女1')).rejects.toThrow('同公司');
    await expect(addTo(U.g, squad.b, '戊一男1')).rejects.toThrow('每人只能參加一隊');
    await expect(addTo(U.f, squad.a, '戊一女2')).rejects.toThrow('最多 10 人');
    // 同公司其他分隊的窗口也看得到這支隊伍
    const r = await as<{ n: number }>(U.g, 'select count(*)::int n from org_squad_members where squad_id = $1', [squad.a]);
    expect(r.rows[0].n).toBe(10);
  });

  it('送出時檢查人數與女性下限；送出後不可調整、刪除，取消送出後才能修改', async () => {
    const minFemale = (await db.query<{ n: number }>(`select min_female n from events where id = 'powerlifting'`)).rows[0].n;
    expect(minFemale).toBe(4);
    await expect(submit(U.f, squad.a, true)).rejects.toThrow('女性至少 4 人');
    await as(U.f, 'delete from org_squad_members where squad_id = $1 and member_id = any($2)', [
      squad.a,
      await ids(['戊二男2', '戊二男3']),
    ]);
    await addTo(U.f, squad.a, '戊一女2');
    await addTo(U.f, squad.a, '戊二女2');
    await submit(U.f, squad.a, true);
    await expect(submit(U.g, squad.b, true)).rejects.toThrow('每隊需 10 人（目前 0 人）');

    await expect(addTo(U.f, squad.a, '戊二男2')).rejects.toThrow('已送出');
    const one = await memberId('戊一男1');
    await expect(as(U.f, 'delete from org_squad_members where squad_id = $1 and member_id = $2', [squad.a, one])).rejects.toThrow('已送出');
    await expect(as(U.f, 'delete from org_squads where id = $1', [squad.a])).rejects.toThrow('不可刪除');
    // 隊員在已送出的隊伍中時，不能直接刪除該隊員
    await expect(as(U.f, 'delete from members where id = $1', [one])).rejects.toThrow('已送出');

    await submit(U.g, squad.a, false);
    await as(U.f, 'delete from org_squad_members where squad_id = $1 and member_id = $2', [squad.a, one]);
    const r = await db.query<{ submitted_at: string | null }>('select submitted_at from org_squads where id = $1', [squad.a]);
    expect(r.rows[0].submitted_at).toBeNull();
  });

  it('健力不再以隊伍報名，也不計入每人項目數', async () => {
    const id = await memberId('戊一男2');
    await expect(as(U.f, `insert into event_entries (event_id, member_id) values ('powerlifting', $1)`, [id])).rejects.toThrow(
      '改以公司為單位',
    );
    // 改版前留下的健力報名不刪除，但不計入每人上限（測試設定為每人 2 項）
    await db.exec('alter table event_entries disable trigger event_entries_before_write');
    await db.query(`insert into event_entries (event_id, member_id) values ('powerlifting', $1)`, [id]);
    await db.exec('alter table event_entries enable trigger event_entries_before_write');
    await as(U.f, `insert into event_entries (event_id, member_id) values ('fun1', $1), ('fun2', $1)`, [id]);
  });

  it('截止後窗口不可組隊或調整，管理員可以；影片連結只接受 http(s)', async () => {
    await as(U.admin, 'update settings set registration_open = false where id = 1');
    await expect(addTo(U.f, squad.a, '戊一男1')).rejects.toThrow('截止');
    await addTo(U.admin, squad.a, '戊一男1');
    await as(U.admin, 'update settings set registration_open = true where id = 1');

    await as(U.admin, `update events set rules = '每人三次試舉', video_url = 'https://youtu.be/abc' where id = 'powerlifting'`);
    await expect(as(U.admin, `update events set video_url = 'javascript:alert(1)' where id = 'fun1'`)).rejects.toThrow('video_url');
    await as(U.f, `update events set rules = 'x' where id = 'fun1'`);
    const r = await db.query<{ rules: string }>(`select rules from events where id = 'fun1'`);
    expect(r.rows[0].rules).toBe('');
  });
});

describe('用餐習慣', () => {
  it('新增「葷食不吃豬」，其他值仍被擋', async () => {
    const id = await memberId('戊一男3');
    await as(U.f, `update member_private set diet = 'meat_no_pork' where member_id = $1`, [id]);
    await expect(as(U.f, `update member_private set diet = 'pork' where member_id = $1`, [id])).rejects.toThrow('diet');
    const r = await db.query<{ diet: string }>('select diet from member_private where member_id = $1', [id]);
    expect(r.rows[0].diet).toBe('meat_no_pork');
  });
});

describe('委外廠商', () => {
  let code = '';
  const count = async (user: string | null, table: string) => {
    const sql = `select count(*)::int n from ${table}`;
    return (user ? await as<{ n: number }>(user, sql) : await db.query<{ n: number }>(sql)).rows[0].n;
  };

  it('只有管理員能建立廠商邀請碼；廠商邀請碼不可與隊伍邀請碼重複', async () => {
    await expect(as(U.f, `insert into vendors (name) values ('X')`)).rejects.toThrow('row-level security');
    code = (
      await as<{ invite_code: string }>(U.admin, `insert into vendors (name, account_limit) values ('執行公司', 1) returning invite_code`)
    ).rows[0].invite_code;
    expect(code).toMatch(/^[0-9A-F]{8}$/);
    expect((await as(U.f, 'select * from vendors')).rows).toEqual([]);
    await expect(asAnon('select * from vendors')).rejects.toThrow('permission denied');
    await expect(as(U.admin, `insert into vendors (name) values ('  ')`)).rejects.toThrow('vendors_name_check');

    const teamCode = await codeOf('戊一隊', '戊');
    await expect(as(U.admin, 'update vendors set invite_code = $1', [teamCode])).rejects.toThrow('已被使用');
    await expect(
      as(U.admin, 'update team_invites set invite_code = $1 where invite_code = $2', [code, teamCode]),
    ).rejects.toThrow('已被使用');
  });

  it('未登入以邀請碼查出身分：廠商邀請碼回傳廠商名稱，隊伍邀請碼回傳隊伍與公司', async () => {
    const v = await asAnon('select kind, vendor_name, is_full, team_id from lookup_invite($1)', [` ${code.toLowerCase()} `]);
    expect(v.rows).toEqual([{ kind: 'vendor', vendor_name: '執行公司', is_full: false, team_id: null }]);
    const t = await asAnon('select kind, team_id, team_name, org_name, vendor_name from lookup_invite($1)', [
      await codeOf('戊一隊', '戊'),
    ]);
    expect(t.rows).toEqual([{ kind: 'team', team_id: team.w1, team_name: '戊一隊', org_name: '戊', vendor_name: null }]);
    expect((await asAnon('select * from lookup_invite($1)', ['NOPE0000'])).rows).toHaveLength(0);
  });

  it('以廠商邀請碼註冊；名額已滿或邀請碼錯誤則整筆註冊失敗', async () => {
    await signUp(U.v1, 'v1@x.tw', { vendor_code: code.toLowerCase() });
    expect((await as(U.v1, 'select my_vendor() name')).rows).toEqual([{ name: '執行公司' }]);
    expect((await as(U.f, 'select my_vendor() name')).rows).toEqual([{ name: null }]);
    expect((await as(U.v1, 'select team_id from my_teams()')).rows).toEqual([]);

    await expect(signUp(U.v2, 'v2@x.tw', { vendor_code: code })).rejects.toThrow('名額已滿');
    await expect(signUp(U.v2, 'v2@x.tw', { vendor_code: 'WRONG000' })).rejects.toThrow('邀請碼錯誤');
    expect((await db.query('select 1 from profiles where id = $1', [U.v2])).rows).toHaveLength(0);
    expect((await asAnon<{ is_full: boolean }>('select is_full from lookup_invite($1)', [code])).rows[0].is_full).toBe(true);
  });

  it('委外廠商帳號與隊伍窗口帳號不能互相兼任', async () => {
    await as(U.admin, 'update vendors set account_limit = 5');
    await expect(as(U.v1, 'select join_team($1, $2)', [team.j, await codeOf('己隊', '己')])).rejects.toThrow(
      '委外廠商帳號不能擔任隊伍窗口',
    );
    await expect(as(U.f, 'select join_vendor($1)', [code])).rejects.toThrow('已是隊伍窗口');
    await expect(as(U.admin, 'select join_vendor($1)', [code])).rejects.toThrow('管理員');
    await expect(as(U.v1, 'select join_vendor($1)', [code])).rejects.toThrow('已是委外廠商帳號');
  });

  it('委外廠商看得到所有隊員、報名與健力隊伍；個資與隊長電話只拿得到隱碼', async () => {
    const id = await memberId('戊一女1');
    await as(U.admin, `update member_private set phone = '0912345678', special_needs = '花生過敏', shirt_size = 'M' where member_id = $1`, [
      id,
    ]);
    await as(U.admin, `update teams set captain_name = '戊隊長', captain_phone = '0987654321' where id = $1`, [team.w1]);

    for (const t of ['members', 'event_entries', 'org_squads', 'org_squad_members']) {
      expect(await count(U.v1, t)).toBe(await count(null, t));
    }
    expect(await count(U.v1, 'members')).toBeGreaterThan(10);
    // 個資、隊伍、邀請碼、公司、窗口名單直接查詢都拿不到
    for (const t of ['member_private', 'teams', 'team_orgs', 'team_invites', 'organizations', 'team_contacts', 'vendors']) {
      expect(await count(U.v1, t)).toBe(0);
    }

    const raw = (await db.query<{ national_id: string }>('select national_id from member_private where member_id = $1', [id])).rows[0];
    const priv = await as(
      U.v1,
      'select national_id, birthday, phone, shirt_size, diet, special_needs from vendor_member_private() where member_id = $1',
      [id],
    );
    expect(priv.rows).toEqual([
      {
        national_id: `${raw.national_id.slice(0, 3)}****${raw.national_id.slice(-3)}`,
        birthday: '1990-**-**',
        phone: '0912***678',
        shirt_size: 'M',
        diet: 'meat',
        special_needs: '花生過敏',
      },
    ]);
    // 太短的手機全部隱藏
    const short = await as(U.v1, 'select phone from vendor_member_private($1) where member_id = $2', [
      team.w1,
      await memberId('戊一男1'),
    ]);
    expect(short.rows).toEqual([{ phone: '****' }]);

    const teams = await as(U.v1, 'select name, captain_name, captain_phone, org_ids from vendor_teams($1)', [team.w1]);
    expect(teams.rows).toEqual([{ name: '戊一隊', captain_name: '戊隊長', captain_phone: '0987***321', org_ids: [org['戊']] }]);
    expect((await as(U.v1, 'select id from vendor_teams()')).rows).toHaveLength(await count(null, 'teams'));

    // 不是委外廠商：查不到；訪客無權呼叫
    expect((await as(U.f, 'select * from vendor_member_private()')).rows).toEqual([]);
    expect((await as(U.f, 'select * from vendor_teams()')).rows).toEqual([]);
    await expect(asAnon('select * from vendor_teams()')).rejects.toThrow('permission denied');
  });

  it('委外廠商不能新增、修改、刪除隊員、報名、隊伍與健力隊伍', async () => {
    const id = await memberId('戊一男4');
    await expect(addMembers(U.v1, team.w1, org['戊'], [row('廠商X', 'M', twId('M', 950))])).rejects.toThrow('row-level security');
    await expect(as(U.v1, 'select update_member($1, $2)', [id, JSON.stringify({ name: '改名', gender: 'M' })])).rejects.toThrow('無權限');
    expect((await as(U.v1, `update members set name = '改名' where id = $1`, [id])).affectedRows).toBe(0);
    expect((await as(U.v1, 'delete from members where id = $1', [id])).affectedRows).toBe(0);
    await expect(as(U.v1, `insert into event_entries (event_id, member_id) values ('fun3', $1)`, [id])).rejects.toThrow(
      'row-level security',
    );
    expect((await as(U.v1, 'delete from event_entries')).affectedRows).toBe(0);
    expect((await as(U.v1, `update teams set captain_name = '廠商'`)).affectedRows).toBe(0);
    await expect(as(U.v1, 'select set_team_orgs($1, $2)', [team.w1, []])).rejects.toThrow('權限不足');
    await expect(as(U.v1, `select create_team('廠商隊', null, null, '{}')`)).rejects.toThrow('活動小組');
    await expect(
      as(U.v1, 'insert into org_squads (org_id, event_id) values ($1, $2)', [org['戊'], 'powerlifting']),
    ).rejects.toThrow('row-level security');
    expect((await as(U.v1, 'update org_squads set submitted_at = null')).affectedRows).toBe(0);
    expect((await as(U.v1, 'delete from org_squad_members')).affectedRows).toBe(0);
    expect((await as(U.v1, 'delete from org_squads')).affectedRows).toBe(0);
    expect((await as(U.v1, `update team_invites set invite_code = 'VENDOR99'`)).affectedRows).toBe(0);
    await expect(as(U.v1, 'select purge_private_data()')).rejects.toThrow('權限不足');
  });

  it('委外廠商可編輯活動設定與比賽項目，但不能新增、刪除項目或改類別', async () => {
    await as(U.v1, `update settings set venue = '廠商場地' where id = 1`);
    await as(U.v1, `update events set rules = '廠商規則', max_per_team = 12 where id = 'fun1'`);
    const r = await db.query<{ venue: string; rules: string; max: number }>(
      `select s.venue, e.rules, e.max_per_team max from settings s, events e where e.id = 'fun1'`,
    );
    expect(r.rows[0]).toEqual({ venue: '廠商場地', rules: '廠商規則', max: 12 });
    await expect(as(U.v1, `update events set category = 'powerlifting' where id = 'fun1'`)).rejects.toThrow('活動小組');
    await expect(as(U.v1, `update events set video_url = 'javascript:alert(1)' where id = 'fun1'`)).rejects.toThrow('video_url');
    await expect(
      as(U.v1, `insert into events (id, name, category, max_per_team) values ('x', 'x', 'fun', 1)`),
    ).rejects.toThrow('row-level security');
    expect((await as(U.v1, `delete from events where id = 'fun4'`)).affectedRows).toBe(0);
    // 一般窗口仍不能改
    expect((await as(U.f, `update settings set venue = '窗口' where id = 1`)).affectedRows).toBe(0);
    await as(U.admin, `update events set max_per_team = 10 where id = 'fun1'`);
  });

  it('管理員可看到廠商帳號並解除，解除後立即失去權限；刪除廠商時帳號綁定一併移除', async () => {
    expect((await as(U.admin, 'select user_id from vendor_contacts')).rows).toEqual([{ user_id: U.v1 }]);
    expect((await as(U.v1, 'select user_id from vendor_contacts')).rows).toEqual([{ user_id: U.v1 }]);
    expect((await as(U.f, 'select * from vendor_contacts')).rows).toEqual([]);
    expect((await as(U.v1, 'delete from vendor_contacts')).affectedRows).toBe(0);

    await as(U.admin, 'delete from vendor_contacts where user_id = $1', [U.v1]);
    expect((await as(U.v1, 'select id from members')).rows).toEqual([]);
    expect((await as(U.v1, 'select * from vendor_teams()')).rows).toEqual([]);
    expect((await as(U.v1, `update settings set venue = 'x' where id = 1`)).affectedRows).toBe(0);
    // 已註冊的帳號可用邀請碼重新綁定
    expect((await as(U.v1, 'select join_vendor($1) name', [code])).rows).toEqual([{ name: '執行公司' }]);

    await as(U.admin, 'delete from vendors');
    expect((await db.query('select * from vendor_contacts')).rows).toEqual([]);
  });
});

describe('活動指南頁面', () => {
  it('預設五個空白頁面；登入者才讀得到', async () => {
    const r = await as<{ id: string; content: string; updated_at: string | null }>(
      U.f,
      'select id, content, updated_at from guide_pages order by sort_order',
    );
    expect(r.rows.map((x) => x.id)).toEqual(['venue', 'schedule', 'uniforms', 'meals', 'transport']);
    expect(r.rows.every((x) => x.content === '' && x.updated_at === null)).toBe(true);
    await expect(asAnon('select * from guide_pages')).rejects.toThrow('permission denied');
  });

  it('管理員與委外廠商可編輯並記錄更新時間；窗口不行；不能新增、刪除或改代碼', async () => {
    await as(U.admin, `update guide_pages set content = '<p>管理員</p>' where id = 'venue'`);
    const vendorCode = (
      await as<{ invite_code: string }>(U.admin, `insert into vendors (name) values ('指南廠商') returning invite_code`)
    ).rows[0].invite_code;
    await as(U.v1, 'select join_vendor($1)', [vendorCode]);
    await as(U.v1, `update guide_pages set content = '<p>廠商</p>' where id = 'meals'`);
    expect((await as(U.f, `update guide_pages set content = 'x' where id = 'venue'`)).affectedRows).toBe(0);

    const r = await db.query<{ id: string; content: string; set: boolean }>(
      `select id, content, updated_at is not null set from guide_pages where id in ('venue', 'meals') order by id`,
    );
    expect(r.rows).toEqual([
      { id: 'meals', content: '<p>廠商</p>', set: true },
      { id: 'venue', content: '<p>管理員</p>', set: true },
    ]);

    await expect(as(U.admin, `insert into guide_pages (id) values ('x')`)).rejects.toThrow('permission denied');
    await expect(as(U.admin, `delete from guide_pages where id = 'venue'`)).rejects.toThrow('permission denied');
    await expect(as(U.admin, `update guide_pages set id = 'y' where id = 'venue'`)).rejects.toThrow('代碼');
    // 內容大小上限（約 6MB）
    await expect(
      as(U.admin, `update guide_pages set content = repeat('a', 6000001) where id = 'venue'`),
    ).rejects.toThrow('guide_pages_content_check');
  });
});

describe('資安強化（2026-11-23 評估）', () => {
  const bare = '00000000-0000-0000-0000-0000000000e4'; // 未經邀請碼、直接呼叫 API 註冊的帳號

  it('未綁定任何身分的帳號讀不到活動指南與公司名稱；窗口、廠商、管理員可以', async () => {
    await signUp(bare, 'bare@x.tw');
    expect((await db.query('select 1 from profiles where id = $1', [bare])).rows).toHaveLength(1);
    expect((await as(bare, 'select id from guide_pages')).rows).toEqual([]);
    expect((await as(bare, 'select * from org_names()')).rows).toEqual([]);
    for (const user of [U.f, U.v1, U.admin]) {
      expect((await as(user, 'select id from guide_pages')).rows).toHaveLength(5);
      expect((await as(user, 'select * from org_names()')).rows.length).toBeGreaterThan(0);
    }
    await expect(asAnon('select public.is_participant()')).rejects.toThrow('permission denied');
  });

  it('未登入角色不能直接存取敏感資料表；活動設定與項目仍可讀、邀請碼查詢仍可用', async () => {
    for (const t of ['members', 'member_private', 'organizations', 'teams', 'team_orgs', 'profiles', 'event_entries']) {
      await expect(asAnon(`select * from ${t} limit 1`)).rejects.toThrow('permission denied');
    }
    expect((await asAnon('select id from settings')).rows).toHaveLength(1);
    expect((await asAnon('select id from events')).rows.length).toBeGreaterThan(0);
    await expect(asAnon(`update settings set venue = 'x'`)).rejects.toThrow('permission denied');
    await expect(asAnon(`delete from events`)).rejects.toThrow('permission denied');
    expect((await asAnon('select * from lookup_invite($1)', ['NOPE0000'])).rows).toHaveLength(0);
  });

  it('活動指南不能新增或刪除頁面（Supabase 預設授權已撤銷）', async () => {
    await expect(as(U.admin, `insert into guide_pages (id) values ('x')`)).rejects.toThrow('permission denied');
    await expect(as(U.v1, `delete from guide_pages`)).rejects.toThrow('permission denied');
  });

  it('身分證重複時不透露證號已被登記', async () => {
    const existing = (await db.query<{ national_id: string }>('select national_id from member_private where national_id is not null limit 1'))
      .rows[0].national_id;
    const gender = ['1', '8'].includes(existing[1]) ? 'M' : 'F';
    const err = await addMembers(U.f, team.w1, org['戊'], [row('重複者', gender, existing)]).catch((e: Error) => e);
    expect(err).toBeInstanceOf(Error);
    expect((err as Error).message).toContain('無法使用');
    expect((err as Error).message).not.toContain(existing);
    expect((err as Error).message).not.toContain('已報名');
  });
});

describe('邀請碼查詢節流（2026-11-23 評估 M2）', () => {
  /** 模擬 PostgREST 帶入的請求標頭（request.headers）後以未登入身分執行 */
  async function asAnonFrom<T = Record<string, unknown>>(headers: Record<string, string>, sql: string, params: unknown[] = []) {
    await db.query(`select set_config('request.headers', $1, false)`, [JSON.stringify(headers)]);
    try {
      return await asAnon<T>(sql, params);
    } finally {
      await db.query(`select set_config('request.headers', '', false)`);
    }
  }
  const lookup = (headers: Record<string, string>, code: string) =>
    asAnonFrom<{ kind: string }>(headers, 'select kind from lookup_invite($1)', [code]);
  const failures = async () =>
    (await db.query<{ ip: string; source: string }>('select ip, source from invite_lookup_failures order by id')).rows;

  it('查錯時記錄來源 IP（cf-connecting-ip 優先，其次 x-real-ip、x-forwarded-for 第一段）；查對不記錄', async () => {
    await db.exec('delete from invite_lookup_failures');
    expect((await lookup({ 'cf-connecting-ip': '198.51.100.1', 'x-forwarded-for': '203.0.113.9, 10.0.0.1' }, 'NOPE0001')).rows).toEqual([]);
    await lookup({ 'x-real-ip': '198.51.100.2', 'x-forwarded-for': '203.0.113.9' }, 'NOPE0002');
    await lookup({ 'x-forwarded-for': ' 203.0.113.9 , 10.0.0.1' }, 'NOPE0003');
    await lookup({}, 'NOPE0004');
    expect(await failures()).toEqual([
      { ip: '198.51.100.1', source: 'cf-connecting-ip' },
      { ip: '198.51.100.2', source: 'x-real-ip' },
      { ip: '203.0.113.9', source: 'x-forwarded-for' },
      { ip: 'unknown', source: 'none' },
    ]);
    expect((await lookup({ 'cf-connecting-ip': '198.51.100.1' }, await codeOf('戊一隊', '戊'))).rows).toEqual([{ kind: 'team' }]);
    expect(await failures()).toHaveLength(4);
  });

  it('同一 IP 15 分鐘內查錯 20 次即暫停（正確邀請碼也查不到），其他 IP 不受影響；超過 15 分鐘後恢復', async () => {
    await db.exec('delete from invite_lookup_failures');
    const code = await codeOf('戊一隊', '戊');
    const a = { 'cf-connecting-ip': '198.51.100.10' };
    for (let i = 0; i < 20; i++) await lookup(a, `NOPE${1000 + i}`);
    await expect(lookup(a, code)).rejects.toThrow('次數過多');
    expect((await lookup({ 'cf-connecting-ip': '198.51.100.11' }, code)).rows).toEqual([{ kind: 'team' }]);
    // 登入後查詢同樣受限
    await db.query(`select set_config('request.headers', $1, false)`, [JSON.stringify(a)]);
    await expect(as(U.a, 'select * from lookup_invite($1)', [code])).rejects.toThrow('次數過多');
    await db.query(`select set_config('request.headers', '', false)`);

    await db.exec(`update invite_lookup_failures set created_at = now() - interval '16 minutes'`);
    expect((await lookup(a, code)).rows).toEqual([{ kind: 'team' }]);
  });

  it('一天前的失敗紀錄會在下次記錄時清除', async () => {
    await db.exec('delete from invite_lookup_failures');
    await lookup({ 'cf-connecting-ip': '198.51.100.20' }, 'NOPE0005');
    await db.exec(`update invite_lookup_failures set created_at = now() - interval '25 hours'`);
    await lookup({ 'cf-connecting-ip': '198.51.100.21' }, 'NOPE0006');
    expect(await failures()).toEqual([{ ip: '198.51.100.21', source: 'cf-connecting-ip' }]);
  });

  it('未登入與登入者都讀不到失敗紀錄；舊版 lookup_team_invite 已撤銷執行權', async () => {
    await expect(asAnon('select * from invite_lookup_failures')).rejects.toThrow('permission denied');
    await expect(as(U.admin, 'select * from invite_lookup_failures')).rejects.toThrow('permission denied');
    await expect(as(U.a, 'delete from invite_lookup_failures')).rejects.toThrow('permission denied');
    await expect(asAnon('select * from lookup_team_invite($1)', ['NOPE0000'])).rejects.toThrow('permission denied');
    await expect(as(U.a, 'select * from lookup_team_invite($1)', ['NOPE0000'])).rejects.toThrow('permission denied');
  });
});

describe('公司地址（接駁車接送、樣衣寄送）', () => {
  const bare = '00000000-0000-0000-0000-0000000000e4'; // 未綁定任何身分的帳號（資安強化測試建立）
  type Addr = { shuttle_address: string | null; sample_address: string | null; sample_same: boolean };
  const read = async (user: string, orgName: string) =>
    (
      await as<Addr>(user, 'select shuttle_address, sample_address, sample_same from org_addresses where org_id = $1', [
        org[orgName],
      ])
    ).rows;
  const upsert = (user: string, orgName: string, a: Partial<Addr>) =>
    as(
      user,
      `insert into org_addresses (org_id, shuttle_address, sample_address, sample_same) values ($1, $2, $3, $4)
       on conflict (org_id) do update set shuttle_address = excluded.shuttle_address,
         sample_address = excluded.sample_address, sample_same = excluded.sample_same`,
      [org[orgName], a.shuttle_address ?? null, a.sample_address ?? null, a.sample_same ?? false],
    );

  beforeAll(async () => {
    await as(U.admin, 'update settings set registration_open = true where id = 1');
  });

  it('同公司任一分隊的窗口都能填寫並共用同一份；其他公司窗口、未綁定帳號、訪客讀寫不到', async () => {
    await upsert(U.f, '戊', { shuttle_address: '台北市信義區一路 1 號', sample_address: '台北市信義區二路 2 號' });
    expect(await read(U.g, '戊')).toEqual([
      { shuttle_address: '台北市信義區一路 1 號', sample_address: '台北市信義區二路 2 號', sample_same: false },
    ]);
    await upsert(U.g, '戊', { shuttle_address: '台北市信義區三路 3 號', sample_same: true });
    expect(await read(U.f, '戊')).toEqual([{ shuttle_address: '台北市信義區三路 3 號', sample_address: null, sample_same: true }]);

    expect(await read(U.h, '戊')).toEqual([]);
    expect(await read(bare, '戊')).toEqual([]);
    await expect(upsert(U.h, '戊', { shuttle_address: '冒填' })).rejects.toThrow('row-level security');
    expect((await as(U.h, `update org_addresses set shuttle_address = '冒改' where org_id = $1`, [org['戊']])).affectedRows).toBe(0);
    await expect(asAnon('select * from org_addresses')).rejects.toThrow('permission denied');
  });

  it('去除空白、空字串存 null；選「同上」時清空樣衣地址；記錄更新時間；長度上限 200 字；不可改所屬公司', async () => {
    await as(U.admin, `update org_addresses set updated_at = now() - interval '1 day' where org_id = $1`, [org['戊']]);
    await upsert(U.f, '戊', { shuttle_address: '  桃園市中壢區四路 4 號 ', sample_address: '新竹市五路 5 號', sample_same: true });
    expect(await read(U.f, '戊')).toEqual([{ shuttle_address: '桃園市中壢區四路 4 號', sample_address: null, sample_same: true }]);
    const fresh = await db.query<{ fresh: boolean }>(
      `select updated_at > now() - interval '1 minute' fresh from org_addresses where org_id = $1`,
      [org['戊']],
    );
    expect(fresh.rows[0].fresh).toBe(true);

    await upsert(U.f, '戊', { shuttle_address: '   ', sample_address: '新竹市五路 5 號' });
    expect(await read(U.f, '戊')).toEqual([{ shuttle_address: null, sample_address: '新竹市五路 5 號', sample_same: false }]);

    await expect(upsert(U.f, '戊', { shuttle_address: 'a'.repeat(201) })).rejects.toThrow('org_addresses_shuttle_address_check');
    await expect(
      as(U.admin, 'update org_addresses set org_id = $1 where org_id = $2', [org['己'], org['戊']]),
    ).rejects.toThrow('不可變更');
  });

  it('委外廠商可讀全部但不能寫；管理員可代填；任何人都不能直接刪除', async () => {
    await upsert(U.admin, '己', { shuttle_address: '台中市西屯區六路 6 號', sample_same: true });
    expect(await read(U.v1, '己')).toEqual([{ shuttle_address: '台中市西屯區六路 6 號', sample_address: null, sample_same: true }]);
    expect(await read(U.h, '己')).toHaveLength(1);
    await expect(upsert(U.v1, '戊', { shuttle_address: '廠商改' })).rejects.toThrow('row-level security');
    expect((await as(U.v1, `update org_addresses set shuttle_address = '廠商改'`)).affectedRows).toBe(0);
    await expect(as(U.f, 'delete from org_addresses where org_id = $1', [org['戊']])).rejects.toThrow('permission denied');
    await expect(as(U.admin, 'delete from org_addresses where org_id = $1', [org['戊']])).rejects.toThrow('permission denied');
  });

  it('報名截止後窗口不可修改，管理員可以', async () => {
    await as(U.admin, 'update settings set registration_open = false where id = 1');
    await expect(upsert(U.f, '戊', { shuttle_address: '截止後' })).rejects.toThrow('報名已截止');
    await upsert(U.admin, '戊', { shuttle_address: '管理員代改' });
    expect((await read(U.f, '戊'))[0].shuttle_address).toBe('管理員代改');
    await as(U.admin, 'update settings set registration_open = true where id = 1');
  });

  it('刪除公司時一併刪除地址', async () => {
    const id = (await as<{ id: string }>(U.admin, `insert into organizations (name) values ('庚') returning id`)).rows[0].id;
    await as(U.admin, `insert into org_addresses (org_id, shuttle_address) values ($1, '高雄市七路 7 號')`, [id]);
    await as(U.admin, 'delete from organizations where id = $1', [id]);
    expect((await db.query('select 1 from org_addresses where org_id = $1', [id])).rows).toEqual([]);
  });
});

describe('公司地址聯絡人（車長、樣衣收件人）', () => {
  type Contacts = {
    shuttle_leader_name: string | null;
    shuttle_leader_phone: string | null;
    sample_recipient_name: string | null;
    sample_recipient_phone: string | null;
  };
  const COLS = ['shuttle_leader_name', 'shuttle_leader_phone', 'sample_recipient_name', 'sample_recipient_phone'] as const;
  const readContacts = async (user: string, orgName: string) =>
    (await as<Contacts>(user, `select ${COLS.join(', ')} from org_addresses where org_id = $1`, [org[orgName]])).rows;
  const setContacts = (user: string, orgName: string, c: Partial<Contacts>) =>
    as(
      user,
      `update org_addresses set shuttle_leader_name = $2, shuttle_leader_phone = $3,
         sample_recipient_name = $4, sample_recipient_phone = $5 where org_id = $1`,
      [org[orgName], ...COLS.map((k) => c[k] ?? null)],
    );

  beforeAll(async () => {
    await as(U.admin, 'update settings set registration_open = true where id = 1');
  });

  it('窗口可填寫車長與樣衣收件人；去除空白、空字串存 null；委外廠商看得到完整電話，其他公司窗口看不到', async () => {
    await setContacts(U.f, '戊', {
      shuttle_leader_name: ' 王車長 ',
      shuttle_leader_phone: '0912-345-678',
      sample_recipient_name: '  ',
      sample_recipient_phone: '(02) 2345-6789 #12',
    });
    const expected = {
      shuttle_leader_name: '王車長',
      shuttle_leader_phone: '0912-345-678',
      sample_recipient_name: null,
      sample_recipient_phone: '(02) 2345-6789 #12',
    };
    expect(await readContacts(U.g, '戊')).toEqual([expected]);
    expect(await readContacts(U.v1, '戊')).toEqual([expected]);
    expect(await readContacts(U.h, '戊')).toEqual([]);
    await expect(asAnon('select shuttle_leader_phone from org_addresses')).rejects.toThrow('permission denied');
  });

  it('姓名上限 50 字；電話只能包含數字、空格與 + - ( ) #，6–30 字', async () => {
    await expect(setContacts(U.f, '戊', { shuttle_leader_name: '王'.repeat(51) })).rejects.toThrow(
      'org_addresses_shuttle_leader_name_check',
    );
    await expect(setContacts(U.f, '戊', { shuttle_leader_phone: '王小明' })).rejects.toThrow(
      'org_addresses_shuttle_leader_phone_check',
    );
    await expect(setContacts(U.f, '戊', { sample_recipient_phone: '12345' })).rejects.toThrow(
      '第 1 位收件人電話',
    );
    await expect(setContacts(U.f, '戊', { sample_recipient_phone: '1'.repeat(31) })).rejects.toThrow(
      '第 1 位收件人電話',
    );
    await setContacts(U.f, '戊', { shuttle_leader_phone: '+886 912 345 678', sample_recipient_name: '李收件' });
    expect((await readContacts(U.f, '戊'))[0]).toMatchObject({
      shuttle_leader_phone: '+886 912 345 678',
      sample_recipient_name: '李收件',
    });
  });

  it('清除個資時一併清除車長與樣衣收件人的姓名、電話，地址保留', async () => {
    await expect(as(U.f, 'select purge_private_data()')).rejects.toThrow('權限不足');
    await as(U.admin, 'select purge_private_data()');
    expect(await readContacts(U.admin, '戊')).toEqual([
      { shuttle_leader_name: null, shuttle_leader_phone: null, sample_recipient_name: null, sample_recipient_phone: null },
    ]);
    const kept = await db.query<{ n: number }>('select count(*)::int n from org_addresses where shuttle_address is not null');
    expect(kept.rows[0].n).toBeGreaterThan(0);
  });
});

describe('接駁車台數', () => {
  const count = async (user: string, orgName: string) =>
    (await as<{ n: number | null }>(user, 'select shuttle_bus_count n from org_addresses where org_id = $1', [org[orgName]])).rows;
  const setCount = (user: string, orgName: string, n: number | null) =>
    as(user, 'update org_addresses set shuttle_bus_count = $2 where org_id = $1', [org[orgName], n]);

  beforeAll(async () => {
    await as(U.admin, 'update settings set registration_open = true where id = 1');
  });

  it('窗口可填 1–99 台，可清空；0、超過 99 被擋；委外廠商讀得到，其他公司窗口讀不到', async () => {
    expect(await count(U.f, '戊')).toEqual([{ n: null }]);
    await setCount(U.f, '戊', 3);
    expect(await count(U.g, '戊')).toEqual([{ n: 3 }]);
    expect(await count(U.v1, '戊')).toEqual([{ n: 3 }]);
    expect(await count(U.h, '戊')).toEqual([]);
    await expect(setCount(U.f, '戊', 0)).rejects.toThrow('org_addresses_shuttle_bus_count_check');
    await expect(setCount(U.f, '戊', 100)).rejects.toThrow('org_addresses_shuttle_bus_count_check');
    await setCount(U.f, '戊', 99);
    await setCount(U.f, '戊', null);
    expect(await count(U.f, '戊')).toEqual([{ n: null }]);
    expect((await as(U.v1, 'update org_addresses set shuttle_bus_count = 5')).affectedRows).toBe(0);
  });

  it('報名截止後窗口不可修改台數，管理員可以', async () => {
    await as(U.admin, 'update settings set registration_open = false where id = 1');
    await expect(setCount(U.f, '戊', 2)).rejects.toThrow('報名已截止');
    await setCount(U.admin, '戊', 2);
    expect(await count(U.f, '戊')).toEqual([{ n: 2 }]);
    await as(U.admin, 'update settings set registration_open = true where id = 1');
  });
});

describe('候補人員名單', () => {
  const place = async (user: string, eventId: string, name: string, position: number | null = null) =>
    as(user, 'select place_reserve($1, $2, $3)', [eventId, await memberId(name), position]);
  const join1 = async (user: string, eventId: string, name: string) =>
    as(user, 'insert into event_entries (event_id, member_id) values ($1, $2)', [eventId, await memberId(name)]);
  const remove = async (user: string, eventId: string, name: string) =>
    as(user, 'delete from event_reserves where event_id = $1 and member_id = $2', [eventId, await memberId(name)]);
  /** 該隊該項目的候補（依順序） */
  const listOf = async (eventId: string, teamId: string, user = U.admin) =>
    (
      await as<{ name: string }>(
        user,
        `select m.name from event_reserves r join members m on m.id = r.member_id
          where r.event_id = $1 and m.team_id = $2 order by r.sort_order`,
        [eventId, teamId],
      )
    ).rows.map((r) => r.name);
  const isRegular = async (eventId: string, name: string) =>
    (await db.query('select 1 from event_entries where event_id = $1 and member_id = $2', [eventId, await memberId(name)])).rows
      .length === 1;

  beforeAll(async () => {
    await as(U.admin, 'update settings set registration_open = true where id = 1');
  });

  it('各項目預設候補上限：同心鼓 10、四關障礙 15、嗨ROX 15、毛毛蟲 10、健力 5', async () => {
    const r = await asAnon<{ id: string; n: number }>('select id, max_reserve n from events order by sort_order');
    expect(r.rows).toEqual([
      { id: 'fun1', n: 10 },
      { id: 'fun2', n: 15 },
      { id: 'fun3', n: 15 },
      { id: 'fun4', n: 10 },
      { id: 'powerlifting', n: 5 },
    ]);
  });

  it('依序排放：預設排最後，可插入指定順位、調整順序；超過人數的順位會接在最後，不留空位', async () => {
    await place(U.f, 'fun3', '戊一男1');
    await place(U.f, 'fun3', '戊一男3', 9);
    await place(U.f, 'fun3', '戊一女1');
    expect(await listOf('fun3', team.w1)).toEqual(['戊一男1', '戊一男3', '戊一女1']);
    await place(U.f, 'fun3', '戊一男4', 2);
    expect(await listOf('fun3', team.w1)).toEqual(['戊一男1', '戊一男4', '戊一男3', '戊一女1']);
    // 往前、往後移動都是「移到第 N 位」
    await place(U.f, 'fun3', '戊一女1', 1);
    expect(await listOf('fun3', team.w1)).toEqual(['戊一女1', '戊一男1', '戊一男4', '戊一男3']);
    await place(U.f, 'fun3', '戊一女1', 3);
    expect(await listOf('fun3', team.w1)).toEqual(['戊一男1', '戊一男4', '戊一女1', '戊一男3']);
    // 移除中間的人後，下一位照樣接在最後
    await remove(U.f, 'fun3', '戊一男4');
    await place(U.f, 'fun3', '戊一男4');
    expect(await listOf('fun3', team.w1)).toEqual(['戊一男1', '戊一女1', '戊一男3', '戊一男4']);
    // 各隊的候補互不影響
    await place(U.g, 'fun3', '戊二男1');
    expect(await listOf('fun3', team.w2)).toEqual(['戊二男1']);
  });

  it('不可超過候補上限；上限調低後仍可調整既有候補的順序；上限 0 不開放候補；健力不走這個函式', async () => {
    await as(U.admin, `update events set max_reserve = 4 where id = 'fun3'`);
    await expect(place(U.f, 'fun3', '戊一女2')).rejects.toThrow('候補最多 4 人');
    await as(U.admin, `update events set max_reserve = 2 where id = 'fun3'`);
    await place(U.f, 'fun3', '戊一男4', 1);
    expect(await listOf('fun3', team.w1)).toEqual(['戊一男4', '戊一男1', '戊一女1', '戊一男3']);
    await as(U.admin, `update events set max_reserve = 0 where id = 'fun3'`);
    await expect(place(U.f, 'fun3', '戊一女2')).rejects.toThrow('不開放候補');
    await as(U.admin, `update events set max_reserve = 15 where id = 'fun3'`);
    await expect(place(U.f, 'powerlifting', '戊一女2')).rejects.toThrow('改以公司為單位');
    await expect(as(U.admin, `update events set max_reserve = -1 where id = 'fun3'`)).rejects.toThrow('max_reserve');
  });

  it('同一項目只能是正式或候補：排進另一邊會自動移出', async () => {
    await join1(U.f, 'fun3', '戊一男4');
    expect(await isRegular('fun3', '戊一男4')).toBe(true);
    expect(await listOf('fun3', team.w1)).toEqual(['戊一男1', '戊一女1', '戊一男3']);
    await place(U.f, 'fun3', '戊一男4', 2);
    expect(await isRegular('fun3', '戊一男4')).toBe(false);
    expect(await listOf('fun3', team.w1)).toEqual(['戊一男1', '戊一男4', '戊一女1', '戊一男3']);
  });

  it('候補不計入每人項目數；已達上限的人不能遞補為正式，且候補順位保留', async () => {
    // 戊一男2 已正式報名 fun1、fun2（測試設定為每人 2 項）
    await place(U.f, 'fun3', '戊一男2');
    await expect(join1(U.f, 'fun3', '戊一男2')).rejects.toThrow('每人最多');
    expect(await listOf('fun3', team.w1)).toEqual(['戊一男1', '戊一男4', '戊一女1', '戊一男3', '戊一男2']);
  });

  it('只有該隊窗口與管理員能安排；委外廠商唯讀；不可繞過 place_reserve 直接寫入', async () => {
    await expect(place(U.g, 'fun3', '戊一女2')).rejects.toThrow('無權限');
    await expect(place(U.v1, 'fun3', '戊一女2')).rejects.toThrow('無權限');
    expect(await listOf('fun3', team.w1, U.g)).toEqual([]);
    expect(await listOf('fun3', team.w1, U.v1)).toHaveLength(5);
    expect((await as(U.g, `delete from event_reserves where event_id = 'fun3'`)).affectedRows).toBe(1); // 只刪得到戊二隊的
    expect((await as(U.v1, 'delete from event_reserves')).affectedRows).toBe(0);
    const id = await memberId('戊一女2');
    await expect(as(U.f, `insert into event_reserves values ('fun3', $1, 1)`, [id])).rejects.toThrow('permission denied');
    await expect(as(U.f, 'update event_reserves set sort_order = 1')).rejects.toThrow('permission denied');
    await expect(asAnon('select * from event_reserves')).rejects.toThrow('permission denied');
    await expect(asAnon(`select place_reserve('fun3', $1)`, [id])).rejects.toThrow('permission denied');
  });

  it('截止後窗口不可調整候補，管理員可以；刪除隊員時一併移出候補', async () => {
    await as(U.admin, 'update settings set registration_open = false where id = 1');
    await expect(place(U.f, 'fun3', '戊一女2')).rejects.toThrow('截止');
    await expect(remove(U.f, 'fun3', '戊一男1')).rejects.toThrow('截止');
    await place(U.admin, 'fun3', '戊一女2', 1);
    await as(U.admin, 'update settings set registration_open = true where id = 1');
    await db.query(`delete from org_squad_members where member_id = $1`, [await memberId('戊一女2')]);
    await as(U.f, 'delete from members where id = $1', [await memberId('戊一女2')]);
    expect(await listOf('fun3', team.w1)).toEqual(['戊一男1', '戊一男4', '戊一女1', '戊一男3', '戊一男2']);
  });
});

describe('健力候補人員', () => {
  const squad: Record<string, string> = {};
  const create = async (key: string, user: string, orgName: string) => {
    squad[key] = (
      await as<{ id: string }>(user, `insert into org_squads (org_id, event_id) values ($1, 'powerlifting') returning id`, [org[orgName]])
    ).rows[0].id;
  };
  const place = async (user: string, key: string, name: string, position: number | null = null) =>
    as(user, 'select place_squad_reserve($1, $2, $3)', [squad[key], await memberId(name), position]);
  const join1 = async (user: string, key: string, name: string) =>
    as(user, 'insert into org_squad_members (squad_id, member_id) values ($1, $2)', [squad[key], await memberId(name)]);
  const submit = (user: string, key: string, on: boolean) =>
    as(user, `update org_squads set submitted_at = ${on ? 'now()' : 'null'} where id = $1`, [squad[key]]);
  const reserves = async (key: string, user = U.admin) =>
    (
      await as<{ name: string }>(
        user,
        `select m.name from org_squad_reserves r join members m on m.id = r.member_id where r.squad_id = $1 order by r.sort_order`,
        [squad[key]],
      )
    ).rows.map((r) => r.name);
  const regulars = async (key: string) =>
    (
      await db.query<{ name: string }>(
        `select m.name from org_squad_members s join members m on m.id = s.member_id where s.squad_id = $1 order by m.name`,
        [squad[key]],
      )
    ).rows.map((r) => r.name);

  beforeAll(async () => {
    await as(U.admin, 'update settings set registration_open = true where id = 1');
    await as(U.admin, 'delete from org_squads');
    // 縮小成隊人數，方便測試送出
    await as(U.admin, `update events set min_per_team = 2, max_per_team = 2, min_female = 1 where id = 'powerlifting'`);
    await create('a', U.f, '戊');
    await create('b', U.g, '戊');
    await create('j', U.h, '己');
  });

  it('依序排放、可插入順位；同公司各分隊同仁都可以，不能選他公司；最多 5 人', async () => {
    await place(U.f, 'a', '戊一男1');
    await place(U.f, 'a', '戊二男1', 9);
    await place(U.g, 'a', '戊一男3', 1);
    expect(await reserves('a')).toEqual(['戊一男3', '戊一男1', '戊二男1']);
    await place(U.f, 'a', '戊一男3', 2);
    expect(await reserves('a')).toEqual(['戊一男1', '戊一男3', '戊二男1']);
    await expect(place(U.f, 'a', '己女1')).rejects.toThrow('同公司');
    await place(U.f, 'a', '戊一男4');
    await place(U.f, 'a', '戊一男5');
    await expect(place(U.f, 'a', '戊二男2')).rejects.toThrow('候補最多 5 人');
    await place(U.f, 'a', '戊一男5', 1); // 額滿時仍可調整順序
    expect(await reserves('a')).toEqual(['戊一男5', '戊一男1', '戊一男3', '戊二男1', '戊一男4']);
    await as(U.f, 'delete from org_squad_reserves where squad_id = $1 and member_id = $2', [squad.a, await memberId('戊一男3')]);
    await place(U.f, 'a', '戊二男2');
    expect(await reserves('a')).toEqual(['戊一男5', '戊一男1', '戊二男1', '戊一男4', '戊二男2']);
  });

  it('一人只能在一隊（正式與候補合計）；同一隊內正式與候補互斥', async () => {
    await expect(place(U.g, 'b', '戊一男1')).rejects.toThrow('每人只能參加一隊');
    await expect(join1(U.g, 'b', '戊一男1')).rejects.toThrow('每人只能參加一隊');
    await join1(U.f, 'a', '戊一男1'); // 遞補為正式
    expect(await reserves('a')).toEqual(['戊一男5', '戊二男1', '戊一男4', '戊二男2']);
    await expect(place(U.g, 'b', '戊一男1')).rejects.toThrow('每人只能參加一隊');
    await place(U.f, 'a', '戊一男1', 2); // 正式改為候補
    expect(await regulars('a')).toEqual([]);
    expect(await reserves('a')).toEqual(['戊一男5', '戊一男1', '戊二男1', '戊一男4', '戊二男2']);
  });

  it('候補不計入成隊人數；送出後仍可調整候補，但不能把正式選手改為候補、也不能遞補', async () => {
    await expect(submit(U.f, 'a', true)).rejects.toThrow('目前 0 人');
    await join1(U.f, 'a', '戊一女1');
    await join1(U.f, 'a', '戊一男1');
    await expect(join1(U.f, 'a', '戊一男5')).rejects.toThrow('最多 2 人');
    expect((await reserves('a'))[0]).toBe('戊一男5'); // 遞補失敗時候補順位保留
    await submit(U.f, 'a', true);
    await place(U.f, 'a', '戊二男2', 1);
    expect(await reserves('a')).toEqual(['戊二男2', '戊一男5', '戊二男1', '戊一男4']);
    await expect(place(U.f, 'a', '戊一男1')).rejects.toThrow('已送出');
    await expect(join1(U.f, 'a', '戊一男5')).rejects.toThrow('已送出');
    expect(await regulars('a')).toEqual(['戊一女1', '戊一男1'].sort());
    expect(await reserves('a')).toEqual(['戊二男2', '戊一男5', '戊二男1', '戊一男4']);
  });

  it('只有該公司窗口與管理員能安排；委外廠商唯讀；不可繞過 place_squad_reserve 直接寫入', async () => {
    await expect(place(U.h, 'a', '戊二女1')).rejects.toThrow('無權限');
    await expect(place(U.v1, 'a', '戊二女1')).rejects.toThrow('無權限');
    expect(await reserves('a', U.h)).toEqual([]);
    expect(await reserves('a', U.v1)).toHaveLength(4);
    expect((await as(U.h, 'delete from org_squad_reserves')).affectedRows).toBe(0);
    expect((await as(U.v1, 'delete from org_squad_reserves')).affectedRows).toBe(0);
    const id = await memberId('戊二女1');
    await expect(
      as(U.f, `insert into org_squad_reserves (squad_id, event_id, member_id, sort_order) values ($1, 'powerlifting', $2, 1)`, [squad.a, id]),
    ).rejects.toThrow('permission denied');
    await expect(as(U.f, 'update org_squad_reserves set sort_order = 1')).rejects.toThrow('permission denied');
    await expect(asAnon('select * from org_squad_reserves')).rejects.toThrow('permission denied');
    await expect(asAnon('select place_squad_reserve($1, $2)', [squad.a, id])).rejects.toThrow('permission denied');
  });

  it('截止後窗口不可調整，管理員可以；上限可由後台調整；刪除隊伍時候補一併移除', async () => {
    await as(U.admin, 'update settings set registration_open = false where id = 1');
    await expect(place(U.f, 'a', '戊二女1')).rejects.toThrow('截止');
    await expect(as(U.f, 'delete from org_squad_reserves where squad_id = $1', [squad.a])).rejects.toThrow('截止');
    await place(U.admin, 'a', '戊二女1', 1);
    expect((await reserves('a'))[0]).toBe('戊二女1');
    await as(U.admin, 'update settings set registration_open = true where id = 1');

    await as(U.admin, `update events set max_reserve = 0 where id = 'powerlifting'`);
    await expect(place(U.g, 'b', '戊二女2')).rejects.toThrow('不開放候補');
    await as(U.admin, `update events set max_reserve = 5 where id = 'powerlifting'`);

    await submit(U.f, 'a', false);
    await as(U.f, 'delete from org_squads where id = $1', [squad.a]);
    expect((await db.query('select 1 from org_squad_reserves where squad_id = $1', [squad.a])).rows).toEqual([]);
    await place(U.g, 'b', '戊一男5'); // 原隊刪除後可加入其他隊
    expect(await reserves('b')).toEqual(['戊一男5']);
    await as(U.admin, `update events set min_per_team = 10, max_per_team = 10, min_female = 4 where id = 'powerlifting'`);
  });
});

describe('樣衣多位收件人', () => {
  type Recipient = { address?: string | null; same?: boolean; name?: string | null; phone?: string | null };
  const r = (x: Recipient) => ({ address: null, same: false, name: null, phone: null, ...x });
  const list = async (user: string, orgName: string) =>
    (await as<{ l: Recipient[] }>(user, 'select sample_recipients l from org_addresses where org_id = $1', [org[orgName]])).rows[0]?.l;
  const legacy = async (orgName: string) =>
    (
      await db.query(
        `select sample_address address, sample_same same, sample_recipient_name name, sample_recipient_phone phone
           from org_addresses where org_id = $1`,
        [org[orgName]],
      )
    ).rows[0];
  /** 同新版前端：upsert 只送收件人清單，不送舊欄位 */
  const save = (user: string, orgName: string, l: unknown) =>
    as(
      user,
      `insert into org_addresses (org_id, shuttle_address, sample_recipients) values ($1, '總公司', $2::jsonb)
       on conflict (org_id) do update set shuttle_address = excluded.shuttle_address, sample_recipients = excluded.sample_recipients`,
      [org[orgName], JSON.stringify(l)],
    );
  /** 同舊版前端：upsert 只送舊欄位 */
  const saveOld = (user: string, orgName: string, x: Recipient) =>
    as(
      user,
      `insert into org_addresses (org_id, sample_address, sample_same, sample_recipient_name, sample_recipient_phone) values ($1, $2, $3, $4, $5)
       on conflict (org_id) do update set sample_address = excluded.sample_address, sample_same = excluded.sample_same,
         sample_recipient_name = excluded.sample_recipient_name, sample_recipient_phone = excluded.sample_recipient_phone`,
      [org[orgName], x.address ?? null, x.same ?? false, x.name ?? null, x.phone ?? null],
    );

  beforeAll(async () => {
    await as(U.admin, 'update settings set registration_open = true where id = 1');
  });

  it('可填多位，各有地址、姓名、電話；去除空白、略過整位空白的；舊欄位等於第 1 位', async () => {
    await save(U.f, '戊', [
      { address: ' 台中廠 ', same: false, name: '甲', phone: ' 0911-111-111 ' },
      { address: '   ', same: false, name: '', phone: null },
      { address: '會被清空', same: true, name: '乙', phone: '0922222222', extra: 'x' },
      { address: '台北辦公室', name: '丙', phone: '(02) 2345-6789 #12' },
    ]);
    const expected = [
      r({ address: '台中廠', name: '甲', phone: '0911-111-111' }),
      r({ same: true, name: '乙', phone: '0922222222' }),
      r({ address: '台北辦公室', name: '丙', phone: '(02) 2345-6789 #12' }),
    ];
    expect(await list(U.g, '戊')).toEqual(expected);
    expect(await list(U.v1, '戊')).toEqual(expected);
    expect(await list(U.h, '戊')).toBeUndefined();
    expect(await legacy('戊')).toEqual(expected[0]);
  });

  it('每位一支電話；錯誤訊息指出是第幾位；最多 20 位；格式不對的資料被擋', async () => {
    await expect(save(U.f, '戊', [{ name: '甲' }, { phone: '0911111111/0922222222' }])).rejects.toThrow('第 2 位收件人電話只能填一支');
    await expect(save(U.f, '戊', [{ phone: '12345' }])).rejects.toThrow('第 1 位收件人電話');
    await expect(save(U.f, '戊', [{ phone: '1'.repeat(31) }])).rejects.toThrow('第 1 位收件人電話');
    await expect(save(U.f, '戊', [{ name: '王'.repeat(51) }])).rejects.toThrow('姓名不可超過 50 字');
    await expect(save(U.f, '戊', [{ address: 'a'.repeat(201) }])).rejects.toThrow('不可超過 200 字');
    const many = (n: number) => Array.from({ length: n }, (_, i) => ({ name: `人${i}` }));
    await expect(save(U.f, '戊', many(21))).rejects.toThrow('最多 20 位');
    await expect(save(U.f, '戊', { name: '甲' })).rejects.toThrow('格式錯誤');
    await expect(save(U.f, '戊', ['甲'])).rejects.toThrow('格式錯誤');
    expect(await list(U.f, '戊')).toHaveLength(3); // 失敗的寫入都沒有留下
    await save(U.f, '戊', many(20));
    expect(await list(U.f, '戊')).toHaveLength(20);
  });

  it('舊版網頁存檔只改到第 1 位，其他收件人保留；第一次填寫也會建立第 1 位', async () => {
    await save(U.f, '戊', [{ address: '台中廠', name: '甲', phone: '0911111111' }, { address: '台北辦公室', name: '乙', phone: '0922222222' }]);
    await saveOld(U.f, '戊', { address: '台中新廠', name: '甲二', phone: '0933333333' });
    expect(await list(U.f, '戊')).toEqual([
      r({ address: '台中新廠', name: '甲二', phone: '0933333333' }),
      r({ address: '台北辦公室', name: '乙', phone: '0922222222' }),
    ]);
    // 只改其他欄位時，收件人不變
    await as(U.f, 'update org_addresses set shuttle_bus_count = 2 where org_id = $1', [org['戊']]);
    expect(await list(U.f, '戊')).toHaveLength(2);

    org['辛'] = (await as<{ id: string }>(U.admin, `insert into organizations (name) values ('辛') returning id`)).rows[0].id;
    await saveOld(U.admin, '辛', { same: true, name: '丁' });
    expect(await list(U.admin, '辛')).toEqual([r({ same: true, name: '丁' })]);
    await save(U.admin, '辛', []);
    expect(await list(U.admin, '辛')).toEqual([]);
    expect(await legacy('辛')).toEqual(r({}));
  });

  it('其他公司窗口與委外廠商不能改；截止後窗口不可修改；檢查函式不對外開放', async () => {
    await expect(save(U.h, '戊', [{ name: '冒填' }])).rejects.toThrow('row-level security');
    expect((await as(U.v1, `update org_addresses set sample_recipients = '[]'`)).affectedRows).toBe(0);
    await as(U.admin, 'update settings set registration_open = false where id = 1');
    await expect(save(U.f, '戊', [])).rejects.toThrow('報名已截止');
    await as(U.admin, 'update settings set registration_open = true where id = 1');
    await expect(as(U.f, `select clean_sample_recipients('[]')`)).rejects.toThrow('permission denied');
  });

  it('清除個資時，所有收件人的姓名與電話一併清除，地址保留', async () => {
    await save(U.f, '戊', [{ address: '台中廠', name: '甲', phone: '0911111111' }, { same: true, name: '乙', phone: '0922222222' }, { name: '丙' }]);
    await as(U.admin, 'select purge_private_data()');
    expect(await list(U.f, '戊')).toEqual([r({ address: '台中廠' }), r({ same: true })]);
    expect(await legacy('戊')).toEqual(r({ address: '台中廠' }));
    const left = await db.query(`select 1 from org_addresses where sample_recipients::text ~ '"(name|phone)": "'`);
    expect(left.rows).toEqual([]);
  });
});
