import { useRef, useState, type FormEvent } from 'react';
import { api } from '../lib/api';
import {
  EMPTY_RECIPIENT,
  MAX_ADDRESS_LENGTH,
  MAX_CONTACT_NAME_LENGTH,
  MAX_SAMPLE_RECIPIENTS,
  cleanAddressInput,
  digitsOnly,
  dropBlankRecipients,
  parseBusCount,
  phoneInputProblem,
} from '../lib/orgAddress';
import type { OrgAddress, OrgAddressInput, SampleRecipient } from '../lib/types';
import { useToast } from './Toast';
import { Field } from './ui';

/** 表單欄位（皆為字串；空字串存檔時轉成 null；台數存檔時轉成數字） */
interface RecipientForm {
  /** 只供 React 辨識，移除中間的人時其他人的輸入框不會重新掛載 */
  key: number;
  address: string;
  same: boolean;
  name: string;
  phone: string;
}
interface FormState {
  shuttle_bus_count: string;
  shuttle_address: string;
  shuttle_leader_name: string;
  shuttle_leader_phone: string;
  recipients: RecipientForm[];
}

const toRecipient = (r: SampleRecipient, key: number): RecipientForm => ({
  key,
  address: r.address ?? '',
  same: r.same,
  name: r.name ?? '',
  phone: r.phone ?? '',
});

const toForm = (a: OrgAddress | null): FormState => ({
  shuttle_bus_count: a?.shuttle_bus_count == null ? '' : String(a.shuttle_bus_count),
  shuttle_address: a?.shuttle_address ?? '',
  shuttle_leader_name: a?.shuttle_leader_name ?? '',
  shuttle_leader_phone: a?.shuttle_leader_phone ?? '',
  // 尚未填寫時先顯示一位空白收件人
  recipients: (a?.sample_recipients.length ? a.sample_recipients : [EMPTY_RECIPIENT]).map(toRecipient),
});

const toInput = (f: FormState): OrgAddressInput => ({
  shuttle_bus_count: parseBusCount(f.shuttle_bus_count),
  shuttle_address: f.shuttle_address,
  shuttle_leader_name: f.shuttle_leader_name,
  shuttle_leader_phone: f.shuttle_leader_phone,
  sample_recipients: f.recipients.map(({ address, same, name, phone }) => ({ address, same, name, phone })),
});

/** 實際會存檔的內容，用來判斷有沒有修改 */
const snapshot = (f: FormState) => JSON.stringify(dropBlankRecipients(cleanAddressInput(toInput(f))));

/**
 * 公司地址與聯絡人表單：接駁車（需要幾台車、接送地址、車長姓名 / 電話）、樣衣寄送（可多位收件人，各有地址、姓名、電話）
 * 用於「我的公司」頁（窗口）與後台「接駁與樣衣」分頁（管理員代填）
 * 呼叫端以 key={address?.updated_at} 掛載：存檔重新載入後以伺服器資料（已去除空白）重新顯示
 */
export function OrgAddressForm({
  orgId,
  address,
  editable,
  onSaved,
  onCancel,
}: {
  orgId: string;
  address: OrgAddress | null;
  editable: boolean;
  onSaved: () => void;
  onCancel?: () => void;
}) {
  const toast = useToast();
  const [form, setForm] = useState<FormState>(() => toForm(address));
  const [saving, setSaving] = useState(false);
  const nextKey = useRef(MAX_SAMPLE_RECIPIENTS);
  const dirty = snapshot(form) !== snapshot(toForm(address));

  const text = (key: Exclude<keyof FormState, 'recipients'>) => ({
    value: form[key],
    onChange: (e: { target: { value: string } }) => setForm({ ...form, [key]: e.target.value }),
    disabled: !editable,
  });
  const setRecipient = (key: number, patch: Partial<RecipientForm>) =>
    setForm((f) => ({ ...f, recipients: f.recipients.map((r) => (r.key === key ? { ...r, ...patch } : r)) }));

  function addRecipient() {
    setForm((f) => ({ ...f, recipients: [...f.recipients, toRecipient(EMPTY_RECIPIENT, nextKey.current++)] }));
  }

  async function submit(e: FormEvent) {
    e.preventDefault();
    setSaving(true);
    try {
      await api.saveOrgAddress(orgId, toInput(form));
      toast.ok('已儲存');
      onSaved();
    } catch (err) {
      toast.error(err);
    } finally {
      setSaving(false);
    }
  }

  // 電話欄不設 maxLength：超過時要顯示提示，不能默默截掉後面的數字
  const phoneHint = (value: string, more: string) => {
    const problem = phoneInputProblem(value);
    return problem && <span className="field-hint-err">{problem.includes('一支') ? `${problem}${more}` : problem}</span>;
  };

  return (
    <form className="stack address-form" onSubmit={submit}>
      <div className="address-groups">
        <section className="address-group">
          <h3 className="address-group-title">接駁車</h3>
          <Field label="需要幾台車" hint="只能輸入數字（1–99）">
            <div className="input-suffix">
              {/*
                只留數字（全形數字轉半形）、最多 2 位；不用 type="number"（會接受 e、小數點、負號），
                也不用 maxLength（會在去除非數字前就截斷貼上的內容，例如「第12台」）
              */}
              <input
                value={form.shuttle_bus_count}
                onChange={(e) => setForm({ ...form, shuttle_bus_count: digitsOnly(e.target.value).slice(0, 2) })}
                inputMode="numeric"
                pattern="[0-9]*"
                placeholder="例如：2"
                aria-label="需要幾台車"
                disabled={!editable}
              />
              <span>台</span>
            </div>
          </Field>
          <Field label="接駁車接送地址" hint="活動當天接駁車到公司接送同仁的地點">
            <input
              {...text('shuttle_address')}
              maxLength={MAX_ADDRESS_LENGTH}
              placeholder="例如：台北市內湖區瑞光路 100 號 1 樓大廳"
            />
          </Field>
          <div className="row-2">
            <Field label="車長姓名">
              <input {...text('shuttle_leader_name')} maxLength={MAX_CONTACT_NAME_LENGTH} autoComplete="off" />
            </Field>
            <Field label="車長電話" hint={phoneHint(form.shuttle_leader_phone, '')}>
              <input {...text('shuttle_leader_phone')} type="tel" inputMode="tel" autoComplete="off" />
            </Field>
          </div>
        </section>

        <section className="address-group">
          <h3 className="address-group-title">樣衣寄送</h3>
          <p className="muted small">樣衣要寄給多位收件人或不同地點時，請按「新增收件人」分開填寫。</p>
          <div className="recipient-list">
            {form.recipients.map((r, i) => {
              const who = `第 ${i + 1} 位收件人`;
              return (
                <div key={r.key} className="recipient" role="group" aria-label={who}>
                  <div className="recipient-head">
                    <b>收件人 {i + 1}</b>
                    {editable && form.recipients.length > 1 && (
                      <button
                        type="button"
                        className="btn btn-xs btn-danger-ghost"
                        aria-label={`移除${who}`}
                        onClick={() => setForm({ ...form, recipients: form.recipients.filter((x) => x.key !== r.key) })}
                      >
                        移除
                      </button>
                    )}
                  </div>
                  <div className="field">
                    <div className="address-sample-head">
                      <span className="field-label">樣衣寄送地址</span>
                      <label className="address-same">
                        <input
                          type="checkbox"
                          checked={r.same}
                          onChange={(e) => setRecipient(r.key, { same: e.target.checked })}
                          disabled={!editable}
                        />
                        <span>同接駁車接送地址</span>
                      </label>
                    </div>
                    <input
                      aria-label={`${who}的樣衣寄送地址`}
                      value={r.same ? form.shuttle_address : r.address}
                      onChange={(e) => setRecipient(r.key, { address: e.target.value })}
                      maxLength={MAX_ADDRESS_LENGTH}
                      placeholder={r.same ? '與接駁車接送地址相同' : '樣衣要寄到哪裡'}
                      disabled={!editable || r.same}
                    />
                  </div>
                  <div className="row-2">
                    <Field label="收件人姓名">
                      <input
                        aria-label={`${who}姓名`}
                        value={r.name}
                        onChange={(e) => setRecipient(r.key, { name: e.target.value })}
                        maxLength={MAX_CONTACT_NAME_LENGTH}
                        autoComplete="off"
                        disabled={!editable}
                      />
                    </Field>
                    <Field label="收件人電話" hint={phoneHint(r.phone, '；其他人請按「新增收件人」')}>
                      <input
                        aria-label={`${who}電話`}
                        value={r.phone}
                        onChange={(e) => setRecipient(r.key, { phone: e.target.value })}
                        type="tel"
                        inputMode="tel"
                        autoComplete="off"
                        disabled={!editable}
                      />
                    </Field>
                  </div>
                </div>
              );
            })}
          </div>
          {editable &&
            (form.recipients.length < MAX_SAMPLE_RECIPIENTS ? (
              <div>
                <button type="button" className="btn btn-sm" onClick={addRecipient}>
                  ＋ 新增收件人
                </button>
              </div>
            ) : (
              <p className="muted small">最多 {MAX_SAMPLE_RECIPIENTS} 位收件人。</p>
            ))}
        </section>
      </div>
      <p className="muted small">
        車長與樣衣收件人的姓名、電話僅提供活動小組與承辦廠商聯絡接駁、寄送樣衣使用，活動結束後清除。
      </p>
      {editable && (
        <div className="actions">
          <button className="btn btn-primary btn-sm" type="submit" disabled={saving || !dirty}>
            {saving ? '儲存中…' : '儲存'}
          </button>
          {onCancel && (
            <button className="btn btn-sm" type="button" onClick={onCancel} disabled={saving}>
              取消
            </button>
          )}
          {dirty && !saving && <span className="muted small">尚未儲存</span>}
        </div>
      )}
    </form>
  );
}
