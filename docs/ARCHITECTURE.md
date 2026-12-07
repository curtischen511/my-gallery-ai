# My Gallery AI — 系統架構與資料表設計（提案 v0.1）

> 依 PROJECT_INSTRUCTIONS.md 第十三節：「請先提出完整系統架構及資料表設計，確認可行後再開始開發。」
> 本文件為開發前的設計提案，待確認後才開始寫程式。

---

## 0. 目錄現況分析

- 專案目錄目前只有 `PROJECT_INSTRUCTIONS.md`，沒有既有程式碼或資料 → 無需遷移，也沒有會被覆蓋的檔案。
- 本機工具：Node.js v26、`clasp` 3.4.1（已登入 Google 帳號）→ 可以直接從本機推送 Apps Script 並部署。
- 開發前會 `git init`，每個階段完成打 tag（`v1.0`、`v1.1`…），作為版本備份。

---

## 1. 可行性重點：GAS Web App 與 PWA 的衝突

這是最需要先確認的一點。

**Apps Script 的 HtmlService 頁面無法成為真正的 PWA**：頁面實際上被包在 `*.googleusercontent.com` 的 iframe 內執行，
因此**無法註冊 Service Worker**，`manifest.json` 也不會被瀏覽器採用。結果是：

| 需求 | 純 GAS HtmlService |
|---|---|
| 加入主畫面 | 只能是「書籤捷徑」，開啟時仍有瀏覽器網址列 |
| App 全螢幕體驗 | ✗ |
| 斷網續傳 / 離線佇列 | ✗（無 Service Worker、無背景續傳） |
| 縮圖快取 | 有限 |
| Google 登入授權 | ✓ 最簡單 |

### 建議架構：前端靜態託管（真 PWA）＋ GAS 作為後端 API

```
┌────────────────────────── 手機 / 電腦瀏覽器 ──────────────────────────┐
│  PWA 前端（HTML/CSS/JS，託管於 GitHub Pages，HTTPS）                  │
│   ├─ Service Worker：App Shell 快取、縮圖快取                        │
│   ├─ IndexedDB：上傳佇列（斷網後恢復）、資料索引快取                  │
│   ├─ Google Identity Services：登入取得 ID Token + Drive 存取權杖     │
│   ├─ Canvas：瀏覽器端產生縮圖（不動原圖）；pdf.js 產生 PDF 首頁縮圖    │
│   └─ Drive 可續傳上傳 (resumable upload)：原檔直接傳到使用者 Drive    │
└───────────────┬───────────────────────────────┬────────────────────────┘
                │ ① 原檔/縮圖（OAuth, drive.file）│ ② JSON API（附 ID Token）
                ▼                               ▼
     ┌─────────────────────┐        ┌──────────────────────────────────┐
     │ Google Drive        │        │ Google Apps Script Web App (API) │
     │  My_Gallery_AI/...  │◄──────►│  ├─ 驗證 ID Token + 帳號白名單     │
     └─────────────────────┘        │  ├─ Sheets 讀寫（LockService）    │
                                    │  ├─ 去重 / 冪等（Upload_ID）       │
     ┌─────────────────────┐        │  ├─ 備份 / 還原（時間觸發器）      │
     │ Google Sheets (DB)  │◄──────►│  ├─ PPTX 縮圖（Drive thumbnail）   │
     └─────────────────────┘        │  └─ AI 代理（金鑰存 Script Props） │
                                    └──────────────┬───────────────────┘
                                                   ▼ ③（V1.1）
                                          AI API（例如 Claude Vision）
```

為什麼這樣分工：

1. **斷網續傳**：Drive 的 resumable upload 本身支援中斷後從斷點續傳；上傳佇列放在 IndexedDB，App 關掉重開也能接續。GAS 單次請求有 50MB / 6 分鐘限制且無法續傳，不適合傳原檔。
2. **安全**：
   - AI 金鑰只存在 GAS 的 Script Properties，前端永遠拿不到。
   - 前端只取得 `drive.file` 權限（只能存取本 App 建立的檔案，看不到使用者其他 Drive 檔案）。
   - GAS API 每個請求都驗證 Google ID Token，並檢查 email 是否在白名單（Settings 表），不是本人一律拒絕。
3. **縮圖**：Apps Script 沒有影像處理能力，因此在瀏覽器用 Canvas 產生 WebP/JPEG 縮圖（長邊 480px），原圖原封不動上傳。PDF 用 pdf.js 轉首頁；PPT/PPTX 由 GAS 讀取 Drive 自動產生的 thumbnail 存入 `90_縮圖`。
4. **圖片顯示**：Drive 檔案維持私人（不開「知道連結者皆可檢視」）。前端用存取權杖讀取縮圖 → blob URL，並由 Service Worker 快取；大圖僅在點開時才載入。

**替代方案（較簡單但功能受限）**：全部用 GAS HtmlService。可以更快做出 V1.0，但「App 體驗」與「網路中斷後恢復上傳」兩項驗收條件無法真正達成。

### 需要使用者協助的前置作業（只需一次）

1. 在 Google Cloud Console 建立 OAuth Client ID（網頁應用程式），授權來源填 GitHub Pages 網址。我會提供逐步說明。
2. 一個 GitHub 帳號（或改用 Firebase Hosting / Cloudflare Pages，亦可）。
3. 手機實機測試：拍照、選圖、加入主畫面需要您在手機上操作並回報；電腦端我可以用瀏覽器自動化實測。

---

## 2. Google Drive 資料夾

```
My_Gallery_AI/
├─ 01_美食/            原始檔
├─ 02_名言金句/
├─ 03_美圖/
├─ 04_PPT/
├─ 05_UI介面/
├─ 06_旅遊/
├─ 90_縮圖/            全部縮圖（檔名 = <ID>_thumb.webp）
└─ 99_系統備份/        Sheets 快照、JSON 匯出、資源回收（軟刪除）
```

- 首次啟動時由 GAS 建立資料夾，資料夾 ID 記錄於 Settings，之後以 ID 存取（改名不影響）。
- **檔名規則**：`<ID>__<原始檔名>`，ID 為唯一碼，確保同名檔案不會互相覆蓋；原始檔名另存於 Sheets。
- **ID 格式**：`G` + `yyyyMMdd` + `-` + 8 碼隨機（例：`G20261204-7f3a9c21`），可讀且不重複。

---

## 3. Google Sheets 資料庫

試算表名稱：`My_Gallery_AI_DB`（放在 `My_Gallery_AI/` 根目錄）。

### 3.1 Gallery（主資料表）

規格要求的 18 個欄位全數保留，另外補上系統運作必要的欄位（標 ★）。

| 欄位 | 型別 | 說明 |
|---|---|---|
| ID | string | 唯一碼，主鍵 |
| Category | enum | `food` / `quote` / `photo` / `ppt` / `ui` / `travel` |
| Title | string | 標題 |
| Original_File_ID | string | Drive 原檔 ID |
| Thumbnail_File_ID | string | Drive 縮圖 ID |
| Original_File_Name | string | 上傳時的原始檔名 |
| Upload_Date | datetime | 上傳時間（ISO 8601，台北時區） |
| Event_Date | date | 拍攝/消費/事件日期；預設取 EXIF 拍攝日期，無則留空 |
| Country | string | 國家 |
| City | string | 縣市 |
| Location | string | 地點／地址 |
| Tags | string | 逗號分隔標籤 |
| Rating | int 0–5 | 喜好星級，0 = 未評 |
| Is_Favorite | bool | 我的最愛 |
| AI_Analysis | JSON | AI 原始輸出（完整保留，不直接覆蓋欄位） |
| Description | string | 描述 |
| Notes | string | 備註 |
| Status | enum | `active` / `pending_review`（AI 結果待確認）/ `deleted`（軟刪除） |
| ★ Extra | JSON | **分類專屬欄位**（見 3.2），避免主表欄位混亂 |
| ★ Field_Status | JSON | 欄位確認狀態，如 `{"Location":"unconfirmed","Extra.shop_name":"ai"}` |
| ★ Mime_Type | string | `image/jpeg`、`application/pdf`… |
| ★ Width / Height | int | 原圖尺寸（瀏覽時保持比例、避免版面跳動） |
| ★ File_Hash | string | SHA-256，偵測重複檔案 |
| ★ Upload_ID | string | 前端產生的上傳識別碼，**冪等鍵**：重試不會重複建立資料 |
| ★ Travel_ID | string | 若屬於某趟旅遊，連到 Travel.ID |
| ★ AI_Status | enum | `none` / `queued` / `done` / `failed` |
| ★ Created_At / Updated_At | datetime | 同步用（手機與電腦以 Updated_At 增量同步） |
| ★ Version | int | 每次修改 +1，防止兩台裝置同時編輯時互相覆蓋 |

### 3.2 Extra 欄位（依分類）

以 JSON 存在 `Extra` 欄，結構由 Categories 表的 `Field_Schema` 定義，前端依 schema 自動產生編輯表單 → 新增欄位不必改程式。

| 分類 | Extra 欄位 |
|---|---|
| 美食 food | shop_name, food_type, food_name, address, map_url, lat, lng, price, currency, review |
| 名言 quote | ocr_raw（原始 OCR，永不覆寫）, text_corrected, meaning, headline, key_sentence, author, source, card_style, card_options |
| 美圖 photo | subject, scene, colors, style |
| PPT ppt | deck_name, topic, purpose, design_style, palette, layout_features, reference_value, page_count |
| UI ui | product_name, product_type（軟體/網站/App）, ui_types[], layout, palette, features, takeaways |
| 旅遊 travel | spot_name, day_no, spot_order, transport |

國家、縣市、地點、日期、星級、備註等**共用欄位一律放主表**，所以「美食＋新竹＋五星＋2026年」這類跨條件篩選不需解析 JSON。

### 3.3 其他工作表

**Categories**
| ID | Name | Folder_ID | Cover_Item_ID | Sort | Field_Schema(JSON) | Item_Count |

**Tags**
| Tag | Category | Count | Created_At |

**Travel**（旅遊主檔）
| ID | Title | Country | Cities | Start_Date | End_Date | Cover_Item_ID | Accommodation | Summary | Notes | Field_Status | Status | Created_At | Updated_At | Version |

**Travel_Days**
| ID | Travel_ID | Day_No | Date | City | Itinerary | Transport | Accommodation | Notes | Item_IDs |

**Settings**（鍵值表）
| Key | Value | Updated_At |
例：`allowed_emails`、`root_folder_id`、各資料夾 ID、`schema_version`、`ai_enabled`、`backup_keep_count`。
（AI 金鑰**不放這裡**，放 Script Properties。）

**Upload_Log**
| Upload_ID | Item_ID | File_Name | File_Hash | Size | Status(`started`/`file_uploaded`/`registered`/`failed`) | Error | Device | Started_At | Finished_At |

---

## 4. 上傳流程（含斷網重試與防重複）

```
選圖/拍照
  → 前端：讀 EXIF 拍攝日期、算 SHA-256、產生縮圖、產生 Upload_ID
  → 存入 IndexedDB 上傳佇列（此時關掉 App 也不會遺失）
  → API: beginUpload(Upload_ID, hash)        ← 若 hash 已存在，提示「此圖已收藏」
  → Drive resumable upload 原檔（中斷 → 下次從斷點續傳）
  → Drive 上傳縮圖
  → API: registerItem(Upload_ID, fileIds, metadata)
        GAS 加鎖 → 若 Upload_ID 已登記則直接回傳既有 ID（冪等）→ 寫入 Gallery
  → 進入確認/編輯畫面（V1.1 起顯示 AI 建議，使用者確認後才寫入）
```

- 若原檔已傳但登記失敗，重試時沿用同一 Upload_ID → 不會產生第二筆資料。
- 每日清理：Upload_Log 中逾 24 小時仍未 `registered` 的孤兒檔案移入 `99_系統備份/回收`（不直接刪除）。

---

## 5. 刪除、備份、還原

- **刪除**：二次確認 → `Status = deleted`，原檔移至 `99_系統備份/回收`；30 天內可在「設定 → 回收筒」還原。永久刪除需再次確認。
- **備份**：每日時間觸發器複製整份試算表到 `99_系統備份/DB_yyyyMMdd`，保留最近 N 份；設定頁可手動備份。
- **還原**：設定頁列出備份 → 選擇 → 先自動備份當前狀態 → 再還原。

---

## 6. 前端畫面結構

底部導覽：首頁｜圖庫｜上傳｜最愛｜設定

- **首頁**：標題、搜尋欄、快速上傳、六大分類封面卡片（名稱＋數量）、最近收藏、我的最愛、最新上傳、總數統計。
- **圖庫**：瀑布流網格（手機 2 欄 / 可切 3 欄 / 電腦依寬度 4–6 欄）、列表模式、篩選面板（分類、上傳日期、事件日期、星級、最愛、國家縣市、標籤、關鍵字可交叉）、排序（最新/最舊/最高星級）、結果數量。無限捲動，每頁 40 筆，只載縮圖。
- **檢視器**：大圖、左右滑動、完整資訊、編輯、星級、最愛、下載原圖、刪除。
- **設定**：帳號、備份/還原、回收筒、AI 設定狀態、分類封面。

視覺：中性色底（暖白/深灰）、單一低飽和主色、圓角 16px 卡片、圖片優先，支援深色模式。

---

## 7. API 設計（GAS `doPost`，JSON）

所有請求格式：`{ action, idToken, payload }`，回應 `{ ok, data | error }`。

| action | 說明 |
|---|---|
| `bootstrap` | 首次初始化資料夾與工作表；回傳設定、分類、統計 |
| `list` | 篩選 + 排序 + 分頁；支援 `since=Updated_At` 增量同步 |
| `get` | 單筆完整資料 |
| `beginUpload` / `registerItem` | 見第 4 節 |
| `update` | 修改欄位（帶 Version，衝突時回傳最新版本讓使用者選擇） |
| `delete` / `restore` / `purge` | 軟刪除 / 還原 / 永久刪除 |
| `setCover` | 設定分類封面 |
| `travel.*` | 旅遊建立、合併多張圖、行程編輯 |
| `backup.create` / `backup.list` / `backup.restore` | 備份還原 |
| `ai.analyze`（V1.1） | 後端呼叫 AI，回傳建議（不自動寫入） |

---

## 8. AI 設計（V1.1，先預留介面）

- GAS 內 `AiProvider` 介面，金鑰存 Script Properties；未設定時 `ai_enabled=false`，所有上傳走手動流程（驗收條件 12）。
- 建議使用具視覺能力的模型（例如 Claude）一次完成 OCR + 分類欄位擷取，要求輸出 JSON 並附每欄 `confidence`。
- **不可編造**：無法確認的店家、地址、作者、地點、日期 → 輸出 `null` 並標記 `unconfirmed`，前端以「待確認」徽章顯示，不能被當成已確認資料參與篩選統計（可選擇是否納入）。
- AI 原始輸出完整保存在 `AI_Analysis`；欄位只在使用者按下「套用」後才寫入。

---

## 9. 專案檔案結構（預計）

```
/
├─ PROJECT_INSTRUCTIONS.md
├─ docs/ARCHITECTURE.md · docs/SETUP.md · docs/TEST_REPORT_V1.0.md
├─ backend/              # Apps Script（clasp 管理）
│   ├─ appsscript.json
│   ├─ Api.gs  Auth.gs  Db.gs  Drive.gs  Upload.gs  Backup.gs  Travel.gs  Ai.gs  Setup.gs
└─ frontend/             # PWA（GitHub Pages）
    ├─ index.html  manifest.webmanifest  sw.js
    ├─ css/app.css
    ├─ js/ app.js  api.js  auth.js  drive.js  upload-queue.js  thumbs.js  exif.js
    │      views/home.js  gallery.js  viewer.js  upload.js  favorites.js  settings.js
    ├─ vendor/pdf.js
    └─ icons/
```

不使用前端框架與建置工具（純 HTML/CSS/JS ES Modules），符合技術架構要求，也方便日後維護。

---

## 10. 開發與驗收計畫

| 階段 | 內容 | 驗收方式 |
|---|---|---|
| V1.0-a | 後端：初始化資料夾/工作表、驗證、CRUD、上傳登記、備份 | clasp 部署後以實際 API 呼叫測試，確認 Drive/Sheets 真的寫入 |
| V1.0-b | 前端：登入、上傳佇列、縮圖、首頁、圖庫、檢視器、篩選、編輯 | 電腦：瀏覽器自動化實測；手機：請您實機測試清單 |
| V1.0-c | 斷網重試、去重、刪除/還原、同步 | 模擬斷網、重複上傳、兩裝置交叉修改 |
| V1.1 | AI 分析 + 人工確認 | 每分類以真實圖片測試 |
| V1.2 | 名言排版卡片、旅遊卡片、批次、多圖整合、進階搜尋 | — |

每階段結束提供：完成項目／尚未完成／實際測試結果／已知問題／下一階段工作。

---

## 11. 決策紀錄

| 日期 | 項目 | 決定 |
|---|---|---|
| 2026-12-04 | 前端託管 | **GitHub Pages PWA ＋ GAS API** |
| 2026-12-04 | 使用者範圍 | **單一使用者**（白名單一個 Google 帳號；GAS 以擁有者身分執行） |
| 2026-12-04 | 上傳與讀圖路徑（修正第 1 節） | 前端**不取得 Drive 權限**。Google 登入只用一次換取後端核發的 30 天 session token；原檔由前端切成 4MB 分塊 → GAS 轉送到 Drive 可續傳工作階段（`upload.begin/chunk/status/finish`）；縮圖與原圖由 GAS 以 base64 回傳，前端快取。原因：`drive.file` 權限無法上傳到 GAS 建立的資料夾，且手機 PWA 每小時重新取得權杖體驗不佳。 |
| 待定 | AI 供應商 | V1.1 開始前決定 |
| 2026-12-07 | 上傳暫存 | iOS Safari 的 File 只是暫存檔參照，數天後會被系統清除（錯誤 "The object can not be found here."）。改為選檔當下把位元組複製成 ArrayBuffer 存入 IndexedDB `files`；遺失時提供「重新選擇」。 |
| 2026-12-07 | 組合（V1.2） | Gallery 新增 `Group_ID`、`Group_Order`，新表 `Groups`；同組檔案放在分類資料夾下的子資料夾。圖庫以 `list(collapse)` 折疊成一張卡。AI 只分析第一張，再只填空白欄位帶入同組其他張。 |
| 2026-12-07 | 店家地址 | `place.lookup`：Gemini + Google 搜尋工具查地址，無搜尋依據的結果一律丟棄；僅供使用者挑選後填入。縣市改為可選可輸入的清單，餐廳小卡比對時「臺／台」視為相同。 |
