// 公司地址與聯絡人（接駁車接送地址、車長；可多位的樣衣收件人，各有寄送地址、姓名、電話）
// 與 org_addresses 的 check constraint 與 trigger 一致，修改時需同步 migration
import type { OrgAddress, OrgAddressInput, SampleRecipient } from './types';

/** 與 org_addresses 的 char_length 上限一致 */
export const MAX_ADDRESS_LENGTH = 200;
export const MAX_CONTACT_NAME_LENGTH = 50;
/** 與 org_addresses 的 shuttle_bus_count check 一致 */
export const MIN_BUS_COUNT = 1;
export const MAX_BUS_COUNT = 99;
/** 與 clean_sample_recipients() 一致 */
export const MAX_SAMPLE_RECIPIENTS = 20;
/** 每個電話欄位只填一支；與資料庫的電話檢查一致：數字、空格與 + - ( ) #，6–30 字 */
export const MAX_CONTACT_PHONE_LENGTH = 30;
export const CONTACT_PHONE_PATTERN = /^[0-9+()# -]{6,30}$/;

const clean = (v: string | null | undefined) => v?.trim() || null;

/** 全形英數字與符號（！到～）、全形空格轉半形；注音 / 倉頡輸入法常打出全形數字 */
const halfWidth = (v: string) =>
  v.replace(/[！-～]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0)).replace(/\u3000/g, ' ');
const cleanPhone = (v: string | null | undefined) => clean(halfWidth(v ?? ''));

/** 台數輸入框只留數字：全形數字轉半形，其餘字元（含小數點、負號、e）一律去除 */
export function digitsOnly(text: string): string {
  return halfWidth(text).replace(/\D/g, '');
}

/** 台數輸入框的文字轉數字；空白為 null */
export function parseBusCount(text: string): number | null {
  const digits = digitsOnly(text);
  return digits ? Number(digits) : null;
}

export const EMPTY_RECIPIENT: SampleRecipient = { address: null, same: false, name: null, phone: null };

const isBlank = (r: SampleRecipient) => !r.same && !r.address && !r.name && !r.phone;

/** 略過整位都沒填的收件人（同 clean_sample_recipients()）；需在檢查之後才做，錯誤訊息的「第 N 位」才對得上畫面 */
export function dropBlankRecipients(input: OrgAddressInput): OrgAddressInput {
  return { ...input, sample_recipients: input.sample_recipients.filter((r) => !isBlank(r)) };
}

/** 去除前後空白、空字串存 null、電話的全形字轉半形；勾選「同接駁車接送地址」時清空該位的樣衣寄送地址（同 org_addresses_before_write） */
export function cleanAddressInput(input: OrgAddressInput): OrgAddressInput {
  return {
    shuttle_bus_count: input.shuttle_bus_count ?? null,
    shuttle_address: clean(input.shuttle_address),
    shuttle_leader_name: clean(input.shuttle_leader_name),
    shuttle_leader_phone: cleanPhone(input.shuttle_leader_phone),
    sample_recipients: input.sample_recipients.map((r) => ({
      address: r.same ? null : clean(r.address),
      same: r.same,
      name: clean(r.name),
      phone: cleanPhone(r.phone),
    })),
  };
}

/**
 * 輸入電話時的即時提示：填了分隔符號或太長（多半是想填兩支以上）、或含有不能用的字元；沒問題回傳 null
 * 不提示「太短」，避免還沒打完就跳錯誤；存檔時由 validateAddressInput 檢查
 */
export function phoneInputProblem(text: string): string | null {
  const v = cleanPhone(text) ?? '';
  if (/[/\\|、,;]/.test(v) || v.length > MAX_CONTACT_PHONE_LENGTH) return '這一欄只能填一支電話';
  if (/[^0-9+()# -]/.test(v)) return '只能用數字、空格與 + - ( ) #';
  return null;
}

/** 檢查長度與電話格式（輸入需先經 cleanAddressInput）；回傳錯誤訊息或 null */
export function validateAddressInput(input: OrgAddressInput): string | null {
  const tooLong = (v: string | null, max: number) => (v?.length ?? 0) > max;
  const badPhone = (v: string | null) => !!v && !CONTACT_PHONE_PATTERN.test(v);
  const phoneRule = '只能填一支，可用數字、空格與 + - ( ) #，6–30 字';
  if (tooLong(input.shuttle_address, MAX_ADDRESS_LENGTH)) return `接駁車接送地址不可超過 ${MAX_ADDRESS_LENGTH} 字`;
  if (tooLong(input.shuttle_leader_name, MAX_CONTACT_NAME_LENGTH)) return `車長姓名不可超過 ${MAX_CONTACT_NAME_LENGTH} 字`;
  const n = input.shuttle_bus_count;
  if (n !== null && (!Number.isInteger(n) || n < MIN_BUS_COUNT || n > MAX_BUS_COUNT))
    return `需要幾台車請填 ${MIN_BUS_COUNT}–${MAX_BUS_COUNT} 的整數`;
  if (badPhone(input.shuttle_leader_phone)) return `車長電話${phoneRule}`;
  if (input.sample_recipients.length > MAX_SAMPLE_RECIPIENTS) return `樣衣收件人最多 ${MAX_SAMPLE_RECIPIENTS} 位`;
  for (const [i, r] of input.sample_recipients.entries()) {
    const who = `第 ${i + 1} 位收件人`;
    if (tooLong(r.address, MAX_ADDRESS_LENGTH)) return `${who}的樣衣寄送地址不可超過 ${MAX_ADDRESS_LENGTH} 字`;
    if (tooLong(r.name, MAX_CONTACT_NAME_LENGTH)) return `${who}姓名不可超過 ${MAX_CONTACT_NAME_LENGTH} 字`;
    if (badPhone(r.phone)) return `${who}電話${phoneRule}`;
  }
  return null;
}

/** 某位收件人實際的樣衣寄送地址（「同接駁車接送地址」取接駁車接送地址） */
export function sampleAddressOf(a: Pick<OrgAddress, 'shuttle_address'>, r: SampleRecipient): string | null {
  return r.same ? a.shuttle_address : r.address;
}

/** 尚未填寫的欄位名稱（不阻擋任何操作，只用來標示「待填寫」）；有多位收件人時註明是第幾位 */
export function missingAddressFields(a: OrgAddress | null | undefined): string[] {
  const missing: string[] = [];
  if (a?.shuttle_bus_count == null) missing.push('需要幾台車');
  if (!a?.shuttle_address) missing.push('接駁車接送地址');
  if (!a?.shuttle_leader_name) missing.push('車長姓名');
  if (!a?.shuttle_leader_phone) missing.push('車長電話');
  const recipients = a?.sample_recipients.length ? a.sample_recipients : [EMPTY_RECIPIENT];
  recipients.forEach((r, i) => {
    const which = recipients.length > 1 ? `（第 ${i + 1} 位）` : '';
    if (!(r.same ? a?.shuttle_address : r.address)) missing.push(`樣衣寄送地址${which}`);
    if (!r.name) missing.push(`樣衣收件人姓名${which}`);
    if (!r.phone) missing.push(`樣衣收件人電話${which}`);
  });
  return missing;
}
