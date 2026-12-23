import { describe, expect, it } from 'vitest';
import {
  EMPTY_RECIPIENT,
  cleanAddressInput,
  digitsOnly,
  dropBlankRecipients,
  missingAddressFields,
  parseBusCount,
  phoneInputProblem,
  sampleAddressOf,
  validateAddressInput,
} from './orgAddress';
import type { OrgAddress, OrgAddressInput, SampleRecipient } from './types';

const EMPTY: OrgAddressInput = {
  shuttle_bus_count: null,
  shuttle_address: null,
  shuttle_leader_name: null,
  shuttle_leader_phone: null,
  sample_recipients: [],
};
const input = (patch: Partial<OrgAddressInput>): OrgAddressInput => ({ ...EMPTY, ...patch });
const to = (patch: Partial<SampleRecipient>): SampleRecipient => ({ ...EMPTY_RECIPIENT, ...patch });
const addr = (patch: Partial<OrgAddress>): OrgAddress => ({
  org_id: 'o1',
  updated_at: '2026-11-27T00:00:00.000Z',
  ...EMPTY,
  ...patch,
});
const SHUTTLE = { shuttle_bus_count: 2, shuttle_address: 'A', shuttle_leader_name: '王車長', shuttle_leader_phone: '0912345678' };
const LI = to({ same: true, name: '李收件', phone: '0223456789' });

describe('cleanAddressInput', () => {
  it('去除前後空白，空字串存 null', () => {
    expect(
      cleanAddressInput(
        input({
          shuttle_address: '  台北市一路 1 號 ',
          shuttle_leader_name: ' 王車長 ',
          sample_recipients: [to({ address: '   ', name: ' 李 ', phone: ' ' })],
        }),
      ),
    ).toEqual(input({ shuttle_address: '台北市一路 1 號', shuttle_leader_name: '王車長', sample_recipients: [to({ name: '李' })] }));
  });
  it('「同接駁車接送地址」時清空該位的地址，姓名電話與其他人照常保留', () => {
    const list = [to({ address: 'B', same: true, name: '李' }), to({ address: 'C', name: '陳' })];
    expect(cleanAddressInput(input({ sample_recipients: list })).sample_recipients).toEqual([
      to({ same: true, name: '李' }),
      to({ address: 'C', name: '陳' }),
    ]);
  });
  it('電話的全形數字與符號轉半形', () => {
    const r = cleanAddressInput(input({ shuttle_leader_phone: '０９１２－３４５－６７８', sample_recipients: [to({ phone: '（０２）２３４５　６７８９＃１２' })] }));
    expect(r.shuttle_leader_phone).toBe('0912-345-678');
    expect(r.sample_recipients[0].phone).toBe('(02)2345 6789#12');
    expect(validateAddressInput(r)).toBeNull();
  });
  it('dropBlankRecipients 只略過整位都沒填的收件人', () => {
    const list = [to({}), to({ same: true }), to({ phone: '0912345678' }), to({})];
    expect(dropBlankRecipients(input({ sample_recipients: list })).sample_recipients).toEqual([list[1], list[2]]);
  });
});

describe('validateAddressInput', () => {
  const recipient = (r: Partial<SampleRecipient>) => validateAddressInput(input({ sample_recipients: [to({ name: '甲' }), to(r)] }));
  it('地址上限 200 字、姓名上限 50 字；收件人的錯誤會指出第幾位', () => {
    expect(validateAddressInput(input({ shuttle_address: 'a'.repeat(200), shuttle_leader_name: '王'.repeat(50) }))).toBeNull();
    expect(validateAddressInput(input({ shuttle_address: 'a'.repeat(201) }))).toContain('接駁車');
    expect(validateAddressInput(input({ shuttle_leader_name: '王'.repeat(51) }))).toContain('車長姓名');
    expect(recipient({ address: 'a'.repeat(201) })).toContain('第 2 位收件人的樣衣寄送地址');
    expect(recipient({ name: '王'.repeat(51) })).toContain('第 2 位收件人姓名');
  });
  it('每欄只能填一支電話：數字、空格與 + - ( ) #，6–30 字（與資料庫檢查一致）', () => {
    for (const ok of ['0912345678', '0912-345-678', '+886 912 345 678', '(02) 2345-6789 #12']) {
      expect(validateAddressInput(input({ shuttle_leader_phone: ok, sample_recipients: [to({ phone: ok })] }))).toBeNull();
    }
    expect(validateAddressInput(input({ shuttle_leader_phone: '王小明' }))).toContain('車長電話');
    expect(recipient({ phone: '12345' })).toContain('第 2 位收件人電話');
    expect(recipient({ phone: '1'.repeat(31) })).toContain('第 2 位收件人電話');
    expect(recipient({ phone: '0911111111/0922222222' })).toContain('只能填一支');
  });
  it('收件人最多 20 位', () => {
    const many = (n: number) => input({ sample_recipients: Array.from({ length: n }, () => to({ name: '甲' })) });
    expect(validateAddressInput(many(20))).toBeNull();
    expect(validateAddressInput(many(21))).toContain('最多 20 位');
  });
});

describe('phoneInputProblem（輸入時的即時提示）', () => {
  it('分隔符號或太長代表想填多支；含其他字元提示可用字元；還沒打完不提示', () => {
    for (const many of ['0911111111/0922222222', '0911111111、0922', '0911111111,', '0911111111／0922', '0911111111；', '0911111111 0922222222 0933333333']) {
      expect(phoneInputProblem(many)).toContain('只能填一支');
    }
    expect(phoneInputProblem('王小明')).toContain('只能用數字');
    for (const ok of ['', '09', '0911-111-111', '０９１１', '(02) 2345-6789 #12 ']) expect(phoneInputProblem(ok)).toBeNull();
  });
});

describe('需要幾台車', () => {
  it('輸入框只留數字（全形轉半形，小數點、負號、e、單位一律去除）', () => {
    expect(digitsOnly('12')).toBe('12');
    expect(digitsOnly('１２')).toBe('12');
    expect(digitsOnly('-1.5e3 台')).toBe('153');
    expect(digitsOnly('abc')).toBe('');
  });
  it('轉成數字，空白為 null', () => {
    expect(parseBusCount('3')).toBe(3);
    expect(parseBusCount('０３')).toBe(3);
    expect(parseBusCount('')).toBeNull();
  });
  it('需為 1–99 的整數（與 DB check 一致）', () => {
    expect(validateAddressInput(input({ shuttle_bus_count: 1 }))).toBeNull();
    expect(validateAddressInput(input({ shuttle_bus_count: 99 }))).toBeNull();
    expect(validateAddressInput(input({ shuttle_bus_count: null }))).toBeNull();
    expect(validateAddressInput(input({ shuttle_bus_count: 0 }))).toContain('幾台車');
    expect(validateAddressInput(input({ shuttle_bus_count: 100 }))).toContain('幾台車');
    expect(validateAddressInput(input({ shuttle_bus_count: 1.5 }))).toContain('幾台車');
  });
});

describe('sampleAddressOf / missingAddressFields', () => {
  it('「同接駁車接送地址」取接駁車接送地址', () => {
    const a = addr({ shuttle_address: 'A' });
    expect(sampleAddressOf(a, to({ same: true }))).toBe('A');
    expect(sampleAddressOf(a, to({ address: 'B' }))).toBe('B');
    expect(sampleAddressOf(a, to({}))).toBeNull();
  });
  it('列出尚未填寫的欄位', () => {
    expect(missingAddressFields(null)).toHaveLength(7);
    expect(missingAddressFields(addr({ ...SHUTTLE }))).toEqual(['樣衣寄送地址', '樣衣收件人姓名', '樣衣收件人電話']);
    expect(missingAddressFields(addr({ ...SHUTTLE, sample_recipients: [LI] }))).toEqual([]);
    expect(missingAddressFields(addr({ ...SHUTTLE, shuttle_bus_count: null, sample_recipients: [LI] }))).toEqual(['需要幾台車']);
    expect(missingAddressFields(addr({ ...SHUTTLE, shuttle_address: null, sample_recipients: [LI] }))).toEqual([
      '接駁車接送地址',
      '樣衣寄送地址',
    ]);
  });
  it('多位收件人時逐位檢查並註明第幾位', () => {
    expect(missingAddressFields(addr({ ...SHUTTLE, sample_recipients: [LI, to({ address: 'B', name: '陳' })] }))).toEqual([
      '樣衣收件人電話（第 2 位）',
    ]);
  });
});
