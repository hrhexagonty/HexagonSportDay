# 交接文件：HexagonSportDay 運動會報名平台

> 更新日期：2026-12-23　｜　最新功能：「健力候補」（`main` 上標題為「新增健力候補」的 commit，本檔隨同提交）
> 本檔記錄**進度、決策、工作慣例與環境細節**；架構、資料模型、前後端規則同步表、UI 規範請看 [CLAUDE.md](CLAUDE.md)，兩份都要讀。

---

## 1. 目前狀態一覽

| 項目 | 狀態 |
| --- | --- |
| 程式碼 | 最新功能為「健力候補」（見第 8 節）；上一個為各項目的「候補人員名單」（`b2ed518`）。本機另有不提交的資安評估報告（見第 6 節） |
| 部署 | GitHub Actions（測試 → 建置 → 部署）已成功；推送 `main` 即自動部署，最新結果以 `gh run list` 為準；網站 https://hrhexagonty.github.io/HexagonSportDay/ |
| 資料庫 | 15 支 migration **全部已套用**到正式 Supabase（見第 3 節） |
| 進行中的工作 | 無。等待使用者提出下一個需求 |
| 正式站使用情況 | 使用者已開始使用：已發放邀請碼（29 組隊伍 × 公司），已有窗口完成註冊 |
| 資安 | 2026-11-23 評估、11-26 修正上線；剩使用者自行處理的帳號與營運設定（見第 8 節） |

---

## 2. 已完成功能（依時間）

| 日期 | commit | 內容 |
| --- | --- | --- |
| 11-17 | `5b4ae10` | 建立報名平台雛形（Vite + React + Supabase、RLS、PGlite 資料庫測試） |
| 11-18 | `15ef114` | 改用 Obsidian & Lime 玻璃擬態介面 |
| 11-18 | `fb13699` | GitHub Actions 部署工具升級至 Node 24 |
| 11-18 | `0ae6823` | 改為以「隊伍」登入：管理員建立隊伍 / 公司，隊伍 × 公司各一組邀請碼 |
| 11-18 | `f22c200` | 後台「隊伍配置」改為拖曳公司到隊伍底下（聯隊 = 一隊多公司） |
| 11-18 | `d8ea3d0` | 首頁版面調整、移除 HEXAGON 字樣、登入頁隊伍改為點選 |
| 11-18 | `4838152` | 首次註冊改為先輸入邀請碼（由邀請碼帶出隊伍）；同一信箱可代表多隊 |
| 11-18 | `8574b19` | 項目報名改為拖曳人偶；報名檢核改為男女分色進度條 |
| 11-19 | `1245145` | 新增「競賽規則」頁（規則文字 + 示範影片連結）與「我的公司」健力組隊 |
| 11-19 | `182124a` | 聯隊隱私：其他公司的窗口只看得到隊員姓名、性別、用餐習慣 |
| 11-19 | `e12083a` | 隊員只需填姓名、性別即可送出；證號 / 生日 / 用餐可之後補，名單標示「資料待補」 |
| 11-20 | `94f9341` | 新增本交接文件 |
| 11-20 | `5800992` | 新增「委外廠商」角色（唯讀後台、個資隱碼、可編輯活動與項目設定）；用餐習慣新增「葷食不吃豬」 |
| 11-20 | `0f33e15` | 每一頁頁尾最下方加入「主辦單位：特耀餐飲服務股份有限公司」「承辦廠商：桔中人娛樂文化有限公司」 |
| 11-20 | `99fb8e6` | 新增活動指南（場地配置、當天活動流程、隊服顏色對照、餐食內容、交通規劃）；後台拆成「活動設定」與「競賽項目設定」，以所見即所得 / HTML 原始碼編輯 |
| 11-26 | `dcdafd4` | 資安強化：已綁定身分才能讀活動指南與公司名稱、CSP、身分證重複訊息不透露證號、CSV 公式注入防護、撤銷未登入者的敏感資料表權限 |
| 11-26 | `2676288` | 邀請碼查詢節流（同一 IP 15 分鐘查錯 20 次暫停）、撤銷舊版 `lookup_team_invite` |
| 11-27 | `7ab4c6b` | 「我的公司」新增接駁車與樣衣寄送資料（接送地址、車長、樣衣寄送地址可同上、樣衣收件人）；後台新增「接駁與樣衣」分頁 |
| 11-27 | `1b7ef72` | 接駁車新增「需要幾台車」（只能輸入數字，1–99）；後台顯示各公司台數與合計 |
| 12-23 | `b2ed518` | 各項目新增「候補人員名單」（可拖曳排順位、預設收合、上限可在後台調整）；後台總覽與 CSV 顯示候補 |
| 12-23 | `1b95603` | 健力每支公司隊伍可排最多 5 位候補；候補區抽成共用元件 `ReservePanel`；後台「健力報名」與 CSV 顯示候補 |
| 12-23 | 「樣衣寄送可新增多位收件人」 | 樣衣寄送改為可新增多位收件人，各有地址、姓名、電話；電話輸入不再默默截斷 |

另外產出（不在 repo）：邀請碼便條 PDF，見第 7 節。

### 最近變更重點

**樣衣多位收件人（2026-12-23）**
- 起因：公司窗口回報樣衣收件人電話「不能有符號、第三個人的電話無法全輸入」。重現後確認：電話欄只設計給一個人（30 字上限、不接受 `/`、`、`），一欄填三支會被擋；改用空格隔開時更糟，**會存檔成功但第三支少了最後 2 碼**。正式資料中可能已有這種截斷的電話，已請使用者到後台「接駁與樣衣」檢查。使用者選擇「改成多位收件人」。
- DB（`20261225000000_sample_recipients.sql`）：`org_addresses.sample_recipients`（jsonb 陣列，最多 20 位，每位 `{address, same, name, phone}`）；`clean_sample_recipients()`（內部函式）整理並檢查，錯誤訊息指出第幾位；既有的一位收件人自動成為第 1 位（不改「最後更新」時間）。舊欄位 `sample_address` 等保留，由 trigger 固定等於第 1 位；舊版網頁存檔只會改到第 1 位，不會清掉其他人。`purge_private_data()` 清除所有收件人的姓名與電話，地址保留。
- 前端：`OrgAddressForm.tsx` 的樣衣寄送改為收件人清單（新增 / 移除、各自可勾「同接駁車接送地址」）；電話輸入框移除 `maxLength`，填了分隔符號或太長時立即提示「這一欄只能填一支電話；其他人請按「新增收件人」」；全形數字與符號自動轉半形。車長電話同樣會提示（車長仍是一家公司一位）。
- 後台「接駁與樣衣」逐位列出收件人；CSV 改為**一位收件人一列**（新增「樣衣收件人序號」欄，「樣衣同上」改名「同接駁車地址」），接駁車資料只放在各公司第一列。
- 展示資料升版為 v14（六角科技有 2 位收件人）。測試：資料庫 78 項、前端 71 項，全部 149 項；另以 playwright 實際操作驗證 25 項。

**健力候補（2026-12-23）**
- DB（`20261224000000_squad_reserves.sql`）：健力 `max_reserve` 設為 5；新資料表 `org_squad_reserves`；`place_squad_reserve(隊伍, 同仁, 第幾位)`；改寫 `org_squad_members_before_write`（其他隊的候補不可加入、以同仁為單位加鎖）；`org_squad_members_after_insert` 讓遞補為正式的人自動離開候補。已送出的隊伍在截止前仍可調整候補。
- 前端：候補區抽成共用元件 `src/components/ReservePanel.tsx`，隊伍頁「項目報名」與「我的公司」共用；`Company.tsx` 的拖曳來源改為 `Source = { squadId, reserve }`；同仁區的候補人員顯示「候」小標。
- 後台：「健力報名」顯示各隊候補與順位、健力名單 CSV 新增最後一欄「正式 / 候補」；「競賽項目設定」的健力也有「候補上限」。
- 展示資料升版為 v13（六角科技的健力草稿有 2 位候補）。測試：資料庫 72 項、前端 66 項，全部 138 項；另以 playwright 真實拖曳驗證健力 28 項、項目候補回歸 24 項。

**候補人員名單（`b2ed518`）**
- DB（`20261223000000_event_reserves.sql`）：`events.max_reserve`（同心鼓、毛毛蟲 10；四關、嗨ROX 15；健力 0）；新資料表 `event_reserves`；`place_reserve(項目, 隊員, 第幾位)` 排入或調整順位（檢查權限、上限，並在同一交易移除同項目的正式報名）；`event_entries_after_insert` 讓加入正式名單的人自動離開同項目候補；直接 insert / update 已撤銷，只能 select / delete。
- 前端：隊伍頁「項目報名」每個項目框下方有可展開的候補區（`EventsPanel.tsx` 的 `renderReserve`，畫面狀態以 `Board = { entries, reserves }` 一起做樂觀更新）；跨項目移動先移除再加入，失敗時放回原位置（候補放回原順位）。隊員名單的已報項目顯示「項目（候補 N）」。
- 後台：填報總覽顯示各項目與各隊候補人數；「項目報名名單」CSV 新增最後一欄「正式 / 候補」（先正式、再依順位列候補）；「隊員總名單」的報名項目含候補；「競賽項目設定」新增「候補上限」。
- 展示資料升版為 v12（六角科技閃電隊的同心鼓有 3 位候補）。測試：資料庫 67 項、前端 65 項，全部 132 項；另以 playwright 真實拖曳驗證 24 項。

**接駁車與樣衣寄送（`7ab4c6b`、`1b7ef72`）**
- DB（`20261127000000_org_addresses.sql`）：`org_addresses`（一家公司一列：`shuttle_address`、`sample_address`、`sample_same`）；該公司任一隊的窗口（`is_org_contact`）與管理員可 select / insert / update，委外廠商唯讀，不開放刪除（刪除公司時 cascade）；`guard_registration_open` 截止鎖定；`org_addresses_before_write` 去除空白、同上時清空 `sample_address`、記錄 `updated_at`；撤銷 anon 全部權限。
- DB（`20261128000000_org_address_contacts.sql`）：新增 `shuttle_leader_name` / `_phone`、`sample_recipient_name` / `_phone`（姓名 ≤ 50 字、電話只能數字空格與 `+ - ( ) #` 6–30 字）；`purge_private_data()` 改為一併清除這四欄（地址保留，回傳值仍為隊員筆數）。
- DB（`20261129000000_org_address_bus_count.sql`，`1b7ef72`）：新增 `shuttle_bus_count`（「需要幾台車」，1–99 整數，可為 null）。前端輸入框用 `inputMode="numeric"` + `orgAddress.ts` 的 `digitsOnly`（全形轉半形、去除非數字、最多 2 位），不用 `type="number"`（會接受 e、小數點、負號）也不用 `maxLength`（會在去除非數字前截斷貼上的內容）；後台「接駁與樣衣」新增「接駁車需求」合計統計卡、表格顯示「需要 N 台」、CSV 多一欄；「待填寫」改為 7 項。
- 前端：`src/lib/orgAddress.ts`（清理、驗證、`sampleAddressOf`、`missingAddressFields`）；共用表單 `src/components/OrgAddressForm.tsx`（「我的公司」頁卡片與後台代填共用，以 `key={updated_at}` 掛載）；後台 `src/pages/admin/Addresses.tsx`（分頁名稱「接駁與樣衣」：統計、搜尋、篩選、CSV、管理員代填）；`DataApi` 新增 `listOrgAddresses` / `saveOrgAddress`（Supabase 端以 upsert 寫入）；「清除所有個資」確認文字已更新。
- 展示資料升版為 v11（六角科技已填範例資料，含台數）。測試：資料庫 60 項，全部 120 項。

**資安強化（`dcdafd4`、`2676288`，依 2026-11-23 資安評估）**
- DB（`20261125000000_security_hardening.sql`）：新增 `is_participant()`（管理員、委外廠商或已綁定隊伍的窗口），控制 `guide_pages` 讀取與 `org_names()`；`add_members` / `update_member` 的身分證重複改為通用訊息；撤銷 anon 對敏感資料表的權限與 `settings` / `events` 的寫入權；撤銷 authenticated 對 `guide_pages` 的新增 / 刪除。
- DB（`20261126000000_invite_throttle.sql`）：`lookup_invite` 改為 volatile，查錯時把來源 IP 記到 `invite_lookup_failures` 並回傳空結果（不 raise，否則紀錄會回滾）；同一 IP 15 分鐘查錯 20 次即暫停；`lookup_team_invite` 撤銷執行權。
- 前端：`vite.config.ts` 的 `securityMeta` 在 build 時加入 CSP 與 Referrer-Policy meta；`/guide` 路由守衛改為 `member`，導覽列「活動指南」只對已綁定身分顯示；CSV 前綴擴充為 `= + - @ Tab CR`（`src/lib/csv.test.ts`）；`.claude/launch.json` 新增 `preview-demo`（port 5175）供 CSP 驗證。
- 測試：`migration.test.ts` 的 beforeAll 模擬 Supabase 預設授權（public schema 新物件自動 grant 給 anon / authenticated）；資料庫測試 50 項，全部 101 項。
- GitHub：已開啟 Dependabot 漏洞警示與自動安全更新。

**活動指南（`99fb8e6`）**
- DB（`20261124000000_guide_pages.sql`）：`guide_pages` 預設五列（venue / schedule / uniforms / meals / transport），只能 update；內容上限 6,000,000 bytes。
- 前端：導覽列「活動指南 ▾」（`Layout.tsx` 的 `GuideMenu`，portal + fixed 定位）；`/guide/:pageId`（`src/pages/Guide.tsx`）；後台「活動設定」頁籤（`SettingsEditor.tsx` 的 `ActivitySettings` + `GuideEditors.tsx`）；編輯器 `src/components/RichText.tsx`；HTML 一律經 `src/lib/richText.ts` 的 `sanitizeHtml`（DOMPurify）過濾；圖片以 `compressImage` 壓縮成 data URI。
- 新增相依：`dompurify`（正式）、`jsdom`（測試用）。展示資料升版為 v9。

**委外廠商（`5800992`）與頁尾（`0f33e15`）**
- DB（`20261123000000_vendor_role.sql`）：`vendors`（廠商名稱、邀請碼、帳號數）、`vendor_contacts`（帳號 ⇄ 廠商）；`is_vendor()`、`bind_vendor`、`join_vendor`、`my_vendor`、`lookup_invite`（取代 `lookup_team_invite`，可查隊伍或廠商邀請碼）、`vendor_teams()`（隊長電話隱碼）、`vendor_member_private()`（證號 / 生日 / 手機隱碼）；廠商對 `members`、`event_entries`、`org_squads`、`org_squad_members` 唯讀，對 `settings`、`events` 可 update（不可改項目代碼 / 類別 / 排序）；隊伍與廠商邀請碼不可重複；`member_private.diet` 新增 `meat_no_pork`。
- 前端：`Role` 新增 `'vendor'`（`SessionInfo.vendorName`）；`/admin` 路由守衛改為 `staff`；廠商只看到「填報總覽、隊伍配置、健力報名、活動設定、競賽項目設定」（活動指南上線前為「活動與項目設定」），`AdminData.readOnly` / `TeamPageData.isVendor` 控制唯讀；管理員在「窗口與邀請碼」最下方「委外廠商」區塊管理廠商邀請碼與帳號；`supabase.ts` 以 `vendorSession` 讓廠商改走隱碼 RPC；`src/lib/mask.ts` 為展示模式的隱碼實作。
- `DataApi` 改名：`registerForTeam` → `registerWithInvite`、`lookupTeamInvite` → `lookupInvite`（`InviteInfo` / `JoinInput` 改為 `kind: 'team' | 'vendor'` 聯集）。
- 展示模式資料當時升版為 v8（活動指南再升為 v9）：新增展示廠商「（範例）活動執行公司」（邀請碼 `VENDOR01`、帳號 `vendor@demo.local` / `demo`）；部分展示隊員用餐為「葷食不吃豬」。
- 頁尾：`Layout.tsx` 的 `CREDITS` 常數（首頁大頁尾與內頁精簡頁尾都顯示在最下方）。

---

## 3. 資料庫 migration 狀態

全部由使用者在 Supabase **SQL Editor** 手動執行（未使用 Supabase CLI 的 migration 紀錄）。**已套用的檔案一律不可再修改**。

| 檔案 | 內容 | 套用 |
| --- | --- | --- |
| `20261117000000_init.sql` | 初始 schema、RLS、trigger、RPC、比賽項目 | 2026-11-17 |
| `20261118000000_team_login.sql` | 改為以隊伍登入、隊伍 × 公司邀請碼 | 2026-11-18 |
| `20261119000000_invite_first.sql` | 先輸入邀請碼、`lookup_team_invite`、一信箱多隊 | 2026-11-18 |
| `20261120000000_company_squads.sql` | 競賽規則欄位、公司組隊（健力）、`org_roster` | 2026-11-19 |
| `20261121000000_member_diets.sql` | 聯隊其他公司只看得到用餐習慣（`member_diets()`） | 2026-11-19 |
| `20261122000000_optional_member_fields.sql` | 證號、生日、用餐改為選填 | 2026-11-19 |
| `20261123000000_vendor_role.sql` | 用餐新增「葷食不吃豬」、委外廠商角色（`vendors`、`vendor_contacts`、隱碼 RPC） | 2026-11-20 |
| `20261124000000_guide_pages.sql` | 活動指南五個頁面（`guide_pages`）；登入可讀、管理員與委外廠商可改 | 2026-11-20 |
| `20261125000000_security_hardening.sql` | 資安強化：已綁定身分才能讀指南與公司名稱（`is_participant`）、身分證重複訊息不透露、anon 撤銷敏感資料表權限、指南不可新增刪除 | 2026-11-26 |
| `20261126000000_invite_throttle.sql` | 邀請碼查詢節流：查錯記錄 IP（`invite_lookup_failures`）並回傳空結果，同一 IP 15 分鐘查錯 20 次暫停；撤銷 `lookup_team_invite` | 2026-11-26 |
| `20261127000000_org_addresses.sql` | 公司地址（`org_addresses`）：接駁車接送地址、樣衣寄送地址（可同上）；該公司窗口與管理員可寫、委外廠商唯讀、截止鎖定 | 2026-11-27 |
| `20261128000000_org_address_contacts.sql` | 車長姓名 / 電話、樣衣收件人姓名 / 電話（電話格式 check）；`purge_private_data()` 一併清除這四欄 | 2026-11-27 |
| `20261129000000_org_address_bus_count.sql` | 接駁車「需要幾台車」（`shuttle_bus_count`，1–99 整數，可為 null） | 2026-11-27 |
| `20261223000000_event_reserves.sql` | 候補人員名單：`events.max_reserve`、`event_reserves`、`place_reserve()`、正式與候補互斥 | 2026-12-23 |
| `20261224000000_squad_reserves.sql` | 健力候補：每支公司隊伍最多 5 人、`org_squad_reserves`、`place_squad_reserve()`、一人一隊含候補 | 2026-12-23 |
| `20261225000000_sample_recipients.sql` | 樣衣多位收件人：`org_addresses.sample_recipients`、`clean_sample_recipients()`、清除個資涵蓋所有收件人 | 2026-12-23 |

**正式資料與種子資料的差異**：健力（powerlifting）的女性下限在正式資料庫是 **3**，migration 種子與 `demoSeed.ts` 仍是 4。項目設定以資料庫為準，程式不寫死。

---

## 4. 使用者已確認的需求決策（不要重複詢問）

- 規模約 24 隊（可能調整）、約 900 人；一家公司可派多隊，多家小公司可合併為一隊（聯隊）。
- 4 項趣味競賽：同心鼓顛球、四關障礙接力、嗨ROX競賽、毛毛蟲大隊接力。每隊每項暫訂 10 人、無男女比例，管理員可在後台修改。
- 公司窗口可替全隊（含聯隊其他公司的隊員）安排比賽項目。
- 證號檢查：身分證與新式居留證（第 2 碼 8 / 9）檢查檢查碼與性別；舊式居留證（2 碼英文）只檢查格式、不判斷性別。
- 健力：以**公司**為單位組隊（不是隊伍），每隊 10 人、至少 3 女（正式設定）；不限隊數；不計入「每人最多 N 項」；截止前可「取消送出」再調整。
- 競賽規則的示範影片：貼連結（http/https），不上傳檔案。
- 邀請碼發給各隊代表；首次註冊必須先輸入邀請碼，不讓使用者自選隊伍；同一窗口可用同一信箱代表多隊。
- 聯隊隱私：自己公司的隊員看得到完整個資；聯隊其他公司的隊員只看得到姓名、性別、用餐習慣。
- 隊員只有姓名、性別必填，其餘可之後補。
- 用餐習慣選項：葷食、葷食不吃豬、蛋奶素、全素。
- 委外廠商：以廠商邀請碼「輸入邀請碼 → 註冊 → 登入」；管理員可建立**多組**廠商邀請碼（每組有廠商名稱、可註冊帳號數）。權限：
  - 填報總覽、各隊隊員名單（姓名、性別、用餐、特殊需求、尺寸、已報項目）、項目報名、隊伍配置、健力報名（含下載 CSV）：**只能檢視**。
  - 證號、生日、手機、**隊長電話**一律隱碼。
  - 「活動設定」與「競賽項目設定」**整頁可編輯**（含報名開關、截止時間、人數上下限、活動指南；使用者已知會影響所有隊伍）。
  - 「窗口與邀請碼」「匯出名單」看不到。
  - 廠商帳號不能同時擔任隊伍窗口。
- 頁尾最下方固定顯示：主辦單位：特耀餐飲服務股份有限公司；承辦廠商：桔中人娛樂文化有限公司。
- 活動指南（場地配置、當天活動流程、隊服顏色對照、餐食內容、交通規劃）：導覽列以「活動指南 ▾」下拉選單呈現；登入才能看；管理員與委外廠商在後台「活動設定」編輯；編輯器為所見即所得 + 可切換 HTML 原始碼（顯示前過濾危險語法）；圖片壓縮後存在頁面內容（每頁約 5MB 上限），不用 Supabase Storage。後台原「活動與項目設定」拆成「活動設定」與「競賽項目設定」兩個頁籤。
- 接駁車與樣衣寄送（2026-11-27）：在「我的公司」填寫，**以公司為單位**（同公司各分隊窗口共用一份）。欄位：需要幾台車（只能輸入數字，1–99）、接駁車接送地址、車長姓名 / 電話、樣衣收件人（2026-12-23 起可多位，各有寄送地址、姓名、電話，地址可勾「同接駁車接送地址」，每位一支電話）。車長目前一家公司一位（不是每台車各一位）；不需要接駁車的公司無法填 0。這兩點已向使用者提出，使用者尚未要求調整。未填只標示「待填寫 N 項」，不阻擋操作；報名截止後只有管理員能改（後台可代填）。**委外廠商看得到完整電話**（廠商要聯絡安排接駁與寄送，例外於隊長電話隱碼）。畫面用詞統一為「**樣衣**」（使用者曾寫「樣服」，已確認統一）。清除個資時車長與收件人一併清除。
- 候補人員名單（2026-12-23）：每隊每項除正式選手外可拖曳填入候補，**依順序排放**；上限為同心鼓顛球 10、四關障礙接力 15、嗨ROX競賽 15、毛毛蟲大隊接力 10；候補區**預設收合**，展開後才能拉人進去。以下是實作時的預設，已在交付時告知使用者，使用者尚未要求調整：候補不計入「每人最多 N 項」、同一項目不能同時是正式與候補、正式選手退出不自動遞補、正式名單未滿也能先排候補、上限可在後台修改。
- 健力候補（2026-12-23）：健力也可設定候補，**最多 5 人**。實作時的解讀與預設（已在交付時告知使用者）：5 人是指**每支公司健力隊伍**各 5 人；一人只能在一隊（正式與候補合計）；已送出的隊伍在截止前仍可調整候補，不必取消送出。
- 資安（2026-11-23 評估）：使用者選擇處理 M1、M2 節流、M3、L1、L2、L4 與 Dependabot，已全部上線。**決定暫不處理**：擋下沒有邀請碼的註冊（需改管理員建立流程）、活動指南限制外部圖片、repo 改 private、換主機（防點擊劫持）。除非使用者再提起，不要重複提議。

---

## 5. 使用者的工作慣例（務必遵守）

### 溝通
- 回答與 commit message 一律**繁體中文**；程式碼註解用**中文**。
- 開啟 `.md` 文件一律用 `code <path>`，不要直接把內容印出來。
- 需求以 `/新功能` 開頭時：**先不要實作**。先檢查與現有功能的矛盾、衝突、可行性問題，提出挑戰與參考解法，等使用者明確指示再規劃或實作。
- 使用者常附截圖說明需求；需求有不明確之處時用選項方式詢問（附推薦選項）。

### 提交與推送
- 只有使用者要求時才 commit / push。常見說法：「提交並推送」、「提交工作目錄中的變更…」、「推送」；若說「完成後自行推送與部署」則可自行推送並確認部署。
- commit message：繁中、第一行一句話說明變更，結尾加
  `Co-Authored-By: Claude Opus 5.6 <noreply@anthropic.com>`（依當時使用的模型調整）。
- 推送 `main` 即自動部署，推送前確認 `npm test` 與 `npm run build` 都通過。

### 資料庫 schema 變更流程
1. 新增 `supabase/migrations/<timestamp>_<name>.sql`（時間戳接在 `20261224000000` 之後），**不要修改已套用的檔案**。
2. 同步更新：`src/lib/types.ts`、`demo.ts`（模擬 RLS / trigger）、`rules.ts` 等前端規則（見 CLAUDE.md 的同步表）；展示資料結構變更時把 `demo.ts` 的 `STORAGE_KEY` 與 `demoSeed.ts` 的 version 一起升版（目前 v14）。新增資料表要 `revoke all ... from anon, authenticated`（Supabase 預設會授權）；需要「登入者可讀」的資料用 `is_participant()` 判斷。
3. 跑 `npx vitest run supabase/tests`、`npm test`、`npm run build`。
4. 請使用者到 Supabase SQL Editor 執行該檔全文。使用者回覆「**SQL 已執行**」後，再提交 / 推送前端。SQL 含 `drop` / `revoke` / `delete` 等字時，SQL Editor 會跳出「Potential issue detected… destructive operations」警告：請事先說明是哪些語句觸發、會不會動到資料，讓使用者放心按 Run query。
5. 前端依賴新 schema 時，**SQL 套用前不可推送**（否則正式站會壞）。順序固定是「先 SQL → 再推送」，中間會有短暫的新舊不相容空窗。
6. 能用 publishable key 驗證的就驗證（例如以 anon 呼叫新 RPC，回 `42501` 代表函式存在但無權限、`PGRST202` 代表不存在；新資料表回 `42501`、不存在回 `PGRST205`；新欄位以 `select=欄位` 查詢，回 `42501` 代表欄位存在、`42703` 代表不存在）；驗證不了的（例如欄位是否可 null）請使用者在 SQL Editor 查 `information_schema.columns`。
7. 更新 CLAUDE.md 的 migration 狀態段落。

---

## 6. 安全與資料界線

- **絕不**索取或使用 Supabase 的 service_role / secret key、資料庫密碼；只用 `.env.local` 裡的 publishable key（它本來就會出現在前端 bundle）。
- 不用使用者的帳號密碼登入任何網站；管理員帳號由使用者在 Supabase Dashboard → Authentication → Add user 建立，再把 `profiles.role` 改為 `super_admin`。
- `.env.local` 不提交。
- `npm run dev` 連的是**正式資料庫**；UI 測試一律用 `npm run dev:demo`（展示模式，port 5174）。不要在正式站建立測試資料。
- 資安評估報告 `資安評估報告_2026-11-23.md` 只存在本機（`.git/info/exclude` 排除 `資安評估報告_*.md`），含攻擊路徑細節，**不可提交、發布或上傳**。repo 是公開的，HANDOFF / CLAUDE.md 也不要寫入 IP、邀請碼、帳號等細節。
- 邀請碼、隊員個資（身分證、生日、手機等）屬敏感資料：邀請碼 CSV / PDF、隊員匯出檔只留在本機，**不可發布成 Artifact、不可上傳到外部服務、不可寫進 repo**。

---

## 7. 環境與操作細節

### 本機 / 帳號
- Windows 10，PowerShell 與 Git Bash 都可用。專案路徑 `C:\Users\owner\HexagonSportDay`。
- repo 的 git 身分已設為 repo-local（`user.name = jim`），不要改全域設定。
- GitHub：repo 為 `hrhexagonty/HexagonSportDay`，`gh` 已登入 `hrhexagonty`。Windows 認證管理員快取了另一個 GitHub 帳號的憑證，直接 `git push` 會用錯帳號，請用：
  ```bash
  git -c credential.helper= -c "credential.helper=!gh auth git-credential" push origin main
  ```
- 部署確認：
  ```bash
  gh run list --repo hrhexagonty/HexagonSportDay --limit 3
  gh run watch <run-id> --repo hrhexagonty/HexagonSportDay --exit-status
  ```
  完成後抓正式站 `index.html` 引用的 `assets/index-*.js`，搜尋這次新增的文字，確認已上線。
- `.env.local`（不提交）：`VITE_SUPABASE_URL` + `VITE_SUPABASE_PUBLISHABLE_KEY`，指向正式專案（ref `sxonocgtoupelrdolumj`）。若換電腦，請使用者提供或從 Supabase Dashboard 取得；GitHub Actions secrets 存放相同的值。

### 本機產出檔（不在 repo，含敏感資料）
- `C:\Users\owner\Downloads\2027集團運動會_隊伍邀請碼_20261119.csv`：後台匯出的邀請碼清單。
- `C:\Users\owner\Downloads\2027集團運動會_邀請碼便條_20261119.pdf`：A4 共 4 頁、29 張便條（每頁 2×4，沿虛線裁切），每張含隊伍、公司、邀請碼、窗口人數、聯隊註記、註冊步驟、網址與截止時間 2027/3/15（一）20:00。尚未實際送印測試裁切尺寸。

### 測試與驗證技巧
- 單元 + 資料庫測試：`npm test`（PGlite 實際跑全部 migration 並模擬 `auth.uid()`、anon / authenticated）。DB 測試輔助函式：`as`、`asAnon`、`addMembers`、`row`、`memberId`、`twId(gender, seq)`；測試用證號要注意性別碼（男 `A1…`、女 `B2…`），否則會先觸發「性別不符」。
- 展示模式資料存在 localStorage `hexagon-sportday-demo-v14`；展示資料的邀請碼為「公司前綴 + 隊伍編號」（例如 `TECH03`），委外廠商為 `VENDOR01`；登入頁有各角色（含委外廠商）的快速登入按鈕。
- 內建瀏覽器窗格很窄，視覺檢查改用 playwright-core + 系統 Edge 截圖（之前的腳本放在舊工作階段的暫存資料夾，已不可用，需要時重新安裝 / 撰寫）。窗格被隱藏時截圖會是全黑，改用 `javascript_tool` 讀 DOM 與 `getBoundingClientRect` 檢查版面。
- 正式站唯讀驗證：從 `.env.local` 讀 URL 與 publishable key（不要印出），用 curl 以 anon 呼叫 REST / RPC，只輸出狀態碼與訊息前段；要測寫入權限時用不可能成立的條件（例如 `settings?id=eq.2`），即使有權限也不會改到資料。腳本寫在暫存資料夾。
- 邀請碼節流：在正式站測試時同一 IP 查錯不要超過 20 次，否則使用者的對外 IP（可能是整個辦公室）會被鎖 15 分鐘；也不要帶偽造的 `CF-Connecting-IP`（Cloudflare 會直接回 403）。
- CSP 驗證：`npx vite build --mode demo --outDir node_modules/.preview-demo --emptyOutDir` 後以 `preview-demo`（port 5175）開啟，監聽 `securitypolicyviolation`；正式站同理（HashRouter 切換路由不會重新載入頁面，監聽器會保留）。
- 瀏覽器：使用者預設 Claude in Chrome；連不上時改用內建瀏覽器，只檢查不需登入的頁面，登入後的頁面請使用者自行確認（不要用使用者的帳號密碼登入）。
- 原生拖曳（HTML5 drag & drop）：內建瀏覽器的 `left_click_drag` 拖不動；改用 playwright-core + 系統 Chrome 的 `locator.dragTo()` 可真實觸發拖放（2026-12-23 用於驗證候補名單）。分頁按鈕的角色是 `tab` 不是 `button`；逾時設短一點（例如 8 秒），選取器寫錯才會立刻失敗。一次只跑一個瀏覽器：毛玻璃畫面很吃繪圖效能，同時開兩個會互相拖慢到逾時。
- 用 Bash heredoc 跑 Python 改檔時，`\t` / `\n` 會被轉成真的 Tab / 換行而弄壞原始碼；內容含反引號（JS 樣板字串）的 heredoc 在 Bash 工具中也會解析失敗。請先用 Write 工具把改檔腳本寫成 `.py`（放暫存資料夾）再執行，或直接用編輯工具。

---

## 8. 待辦與未驗證事項

- [ ] **樣衣多位收件人（2026-12-23）**：程式、測試、展示模式驗證已完成。`20261225000000_sample_recipients.sql` 已套用（未登入讀取 `sample_recipients`、呼叫 `clean_sample_recipients` 皆回 42501；不存在的欄位回 42703）。尚未在正式站實測登入後的填寫與後台顯示（避免建立測試資料），請使用者以真實公司確認；並請回報問題的公司窗口重新填寫、使用者檢查已存的電話是否有少碼。
- [ ] **健力候補（2026-12-23）**：程式、測試、展示模式驗證都已完成並推送。`20261224000000_squad_reserves.sql` 已套用（未登入讀取 `org_squad_reserves`、呼叫 `place_squad_reserve` 皆回 42501；健力 `max_reserve` 為 5）。尚未在正式站實測登入後的拖曳與後台顯示（避免建立測試資料），請使用者以真實公司確認。
- [ ] **候補人員名單（2026-12-23，`b2ed518`）**：程式、測試、展示模式驗證都已完成。`20261223000000_event_reserves.sql` 已套用（未登入讀取 `event_reserves`、呼叫 `place_reserve` 皆回 42501；`events.max_reserve` 為 10 / 15 / 15 / 10 / 0）。已推送並部署（run 51272200138，正式網站的程式已含候補區，未登入頁面無錯誤）。尚未在正式站實測登入後的拖曳與後台顯示（避免建立測試資料），請使用者以真實隊伍確認。
- [x] **資安強化（2026-11-26 上線，`dcdafd4`）**：依本機的資安評估報告（`資安評估報告_2026-11-23.md`，已列入 `.git/info/exclude`，**不可提交到公開 repo**）完成 M1、M3、L1、L2、L4。`20261125000000_security_hardening.sql` 已套用並以未登入身分驗證（敏感資料表與 `is_participant` / `org_names` 皆回 42501，`settings`、`events`、`lookup_invite` 照常）；正式站未登入頁面監聽 `securitypolicyviolation` 為 0，使用者登入後檢查活動指南與後台也正常。報告中標為「可選」或「視需要」的項目（擋下沒有邀請碼的註冊、限制外部圖片、repo 改 private、換主機）使用者決定暫不處理。
- [x] **邀請碼查詢節流（2026-11-26 套用）**：`20261126000000_invite_throttle.sql` 已套用，前端不需改版（空結果原本就顯示「邀請碼錯誤」）。正式環境實測：`lookup_team_invite` 回 42501；帶偽造 `X-Forwarded-For` / `X-Real-IP` 查假邀請碼回 `[]`，失敗紀錄的 `source` 為 `cf-connecting-ip`、IP 為真實來源（偽造值無效）；自帶 `CF-Connecting-IP` 的請求被 Cloudflare 以 403（error code 1000）擋下。
- [x] Dependabot：2026-11-26 已以 `gh api` 開啟漏洞警示（vulnerability-alerts）與自動安全更新（automated-security-fixes）。Dependabot 的 PR 不會跑 CI（workflow 只在推送 `main` 時執行），合併後才在部署流程中跑測試，測試失敗就不會部署；收到 Dependabot PR 時，合併前先在本機跑 `npm test` 與 `npm run build`。
- [ ] **需要幾台車（2026-11-27，`1b7ef72`）**：接駁車區塊最上方新增「需要幾台車」（只能輸入數字，1–99；全形數字自動轉半形），後台「接駁與樣衣」顯示各公司台數與「接駁車需求」合計、CSV 多一欄。`20261129000000_org_address_bus_count.sql` 已套用（未登入查詢 `shuttle_bus_count` 回 42501、不存在的欄位回 42703，表示欄位已建立）。車長目前仍是每家公司一位（未改為每台車各一位）；不需要接駁車的公司無法填 0（範圍 1–99）。展示資料升版為 v11。已推送並部署（run 46009627638，正式網站的程式已含新欄位）。尚未在正式站實測填寫與後台合計（避免建立測試資料），請使用者以實際公司資料確認。
- [ ] **接駁與樣衣寄送（2026-11-27）**：「我的公司」新增「接駁車與樣衣寄送」卡片：接駁車接送地址、車長姓名 / 電話、樣衣寄送地址（可勾選同上）、樣衣收件人姓名 / 電話；後台新增「接駁與樣衣」分頁（統計、搜尋、CSV、管理員代填）。`20261127000000_org_addresses.sql` 已套用（未登入讀寫 `org_addresses` 皆回 42501）；`20261128000000_org_address_contacts.sql` 已套用（未登入查詢新欄位回 42501、不存在的欄位回 42703，表示欄位已建立）。使用者決定：委外廠商看得到完整電話、用詞統一為「樣衣」。清除個資時一併清除車長與收件人（地址保留）。展示資料升版為 v10（六角科技已填範例資料）。已推送並部署（`7ab4c6b`）。尚未在正式站實測窗口填寫與後台顯示（避免建立測試資料），請使用者以實際公司資料確認；清除個資函式更新後也未在正式站執行驗證（只有管理員能呼叫，且會真的清除資料）。
- [ ] 資安評估中需使用者自行處理的設定：Supabase / GitHub 兩步驟驗證、密碼長度與 Leaked password protection、收斂各隊窗口名額、個資匯出與清除流程（見報告第 6、7 節）。

- [ ] **活動指南正式站實測**：`20261124000000_guide_pages.sql` 已套用；2026-11-26 使用者登入後檢查活動指南各頁與後台顯示正常。尚未驗證：實際編輯存檔，以及大內容（數 MB 圖片）是否會被 Supabase API 的請求大小限制擋下。

- [ ] **委外廠商正式站實測**：`20261123000000_vendor_role.sql` 已套用（anon 呼叫 `lookup_invite` 回 P0001、其餘廠商函式與 `vendors` 表回 `42501`），前端已部署；但正式站尚未實測「管理員建立廠商邀請碼 → 廠商註冊 → 後台唯讀與隱碼」（避免在正式資料庫建立測試資料），請使用者以真正要給廠商的邀請碼實測。
- [ ] **正式站實測**：只填姓名、性別新增一位隊員，確認可存檔（為避免在正式資料庫產生測試資料，交接前未實測；資料庫是否已允許 null 依使用者回報判斷）。若出現「欄位不可為空」之類錯誤，代表 `20261122` 未套用成功。
- [ ] 競賽規則頁的 YouTube 示範影片：嵌入畫面在預覽窗格顯示為黑畫面，實際播放未驗證。
- [ ] 邀請碼便條 PDF 未實際列印測試裁切。
- 已知殘留風險（已告知使用者）：
  - 身分證重複時訊息已改為不透露證號，但因資料庫仍拒絕重複寫入，「被拒絕」本身仍可用來推測某人已報名；要完全消除需改為允許重複、由管理員事後審核。
  - 仍可直接呼叫 Auth API 註冊（不帶邀請碼），但這種帳號讀不到任何活動資料；因不驗證信箱，別人的信箱可能被搶先註冊，需自訂 SMTP 並開啟 Confirm email 才能解決。
  - 已登入窗口以 `join_team` 猜同隊其他公司的邀請碼不受節流（需知道隊伍 ID，目標只有同隊的少數幾組）。
- 建議（尚未處理，視使用者需要）：Supabase Auth 建議關閉「Confirm email」，或設定自訂 SMTP；內建寄信服務只寄給專案成員，公司窗口收不到驗證信。
- 目前沒有進行中的實作任務。
