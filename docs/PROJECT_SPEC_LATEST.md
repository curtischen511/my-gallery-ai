# My Gallery AI｜AI 智慧圖片收藏管理系統 — 最新完整規格書

> 用途：一份文件就能掌握「要做什麼、已做到哪、接下來怎麼做」。給自己或任何 AI 開發者接手使用。
> 整合來源：`PROJECT_INSTRUCTIONS.md`（V1 原始需求）、`Upgrade Roadmap V2.0.md`（V2 升級需求）、`docs/SYSTEM_OVERVIEW.md`、`docs/V2.0-A_PLAN.md`，並對照實際程式碼。
> 截至：2026-12-09　｜　分支 `v2.0`　｜　後端 `2.0.0-b3`（Schema v5）　｜　前端 SW `v2.0.0-b4.1`（B4 修正，已推送 v2.0＝beta 測試版，待手機實測）
> 圖例：✅ 已完成　🟡 部分完成　⬜ 尚未實作

---

## 1. 產品定位

一套**手機優先**的個人智慧圖庫（PWA），不是單純的上傳工具。

- 拍照／選圖 → 存到**自己的 Google Drive**，索引存在**自己的 Google Sheets**。
- **Google Gemini** 協助辨識內容、取標題、填欄位、分類；AI 結果一律只是「建議」。
- 依日期、分類、星級、地點、標籤、關鍵字交叉搜尋。
- 單一使用者（Email 白名單），手機與電腦資料同步。

**六大分類**：美食收藏、名言金句、美圖收藏、PPT 收藏、UI 介面收藏、旅遊紀錄。

---

## 2. 不可違反的原則（所有版本通用）

| # | 原則 |
|---|---|
| 1 | **不刪除、不覆蓋原始檔**；縮圖、預覽圖另存。 |
| 2 | 不更換 Gallery ID、Drive 檔案 ID、Drive 資料夾；不清空或重建 Sheets。 |
| 3 | 新增欄位必須**向下相容**舊資料；Schema 變更須先寫變更文件。 |
| 4 | API 金鑰只存在後端（GAS Script Properties），前端永遠拿不到。 |
| 5 | 使用者私人圖片不可公開；所有檔案經後端驗證身分後才回傳。 |
| 6 | 上傳必須**冪等**（同一 Upload_ID 不重複建立），同 SHA-256 偵測重複。 |
| 7 | 刪除需二次確認，採軟刪除＋回收筒；還原前先自動備份。 |
| 8 | AI 不可編造：店名、地址、作者、出處、地點、日期、價格、營業時間沒有證據就留空／標記待確認；不得覆蓋使用者已確認資料。 |
| 9 | AI 未設定或失敗時，手動收藏必須完全可用。 |
| 10 | 離線資料與雲端資料不可互相覆蓋；衝突時讓使用者選擇。 |
| 11 | 尚未上傳的草稿與原檔（IndexedDB `files`／`queue`）永不自動清除。 |
| 12 | 每次修改前端都要更新 `frontend/sw.js` 的 `VERSION`（與 `js/config.js` 的 `APP_VERSION` 一起改），否則手機不會更新。 |
| 13 | 分階段開發，每階段都要測試、有版本號、可回復；正式版（`main`）與正式後端部署在 V2.0 合併前不動。 |

---

## 3. 技術架構

```
┌──────────────── 手機 / 電腦瀏覽器 ────────────────┐
│ PWA 前端（純 HTML/CSS/JS ES Modules，無框架、無建置）│
│  託管：GitHub Pages（main → 根目錄正式版；v2.0 → /beta/）│
│  ├ Service Worker：App Shell 快取優先、版本化快取       │
│  ├ IndexedDB：本機資料鏡像、上傳佇列、原檔位元組、縮圖/預覽快取│
│  ├ Google Identity Services：Google 登入取 ID Token     │
│  ├ Canvas：縮圖 480px、預覽圖 1600px（不動原圖）        │
│  ├ pdf.js（CDN）：PDF 首頁縮圖                          │
│  └ Web Crypto：SHA-256 去重                             │
└──────────────┬────────────────────────────────────┘
               │ POST（text/plain，避免 CORS 預檢）
               │ { action, token, payload } → { ok, data | error }
               ▼
┌──────────── Google Apps Script Web App（後端）───────────┐
│ ID Token 驗證 → 30 天 session token（只存 SHA-256）       │
│ Sheets 讀寫（LockService 加鎖、CacheService 快取資料表）  │
│ Drive 可續傳上傳（前端 4MB 分塊 → GAS 轉送）             │
│ Gemini（含 Google 搜尋工具）                              │
│ 每日 03:00 觸發器：備份、清理孤兒檔、清除過期 session     │
└──────┬───────────────────┬────────────────────┬──────────┘
       ▼                   ▼                    ▼
  Google Drive         Google Sheets        Google Gemini API
```

### 關鍵設計決策
| 決策 | 原因 |
|---|---|
| 前端放 GitHub Pages，不用 GAS HtmlService | HtmlService 在 iframe 內無法註冊 Service Worker，不能成為真 PWA |
| 前端不拿 Drive 權限，檔案全經 GAS 轉送 | `drive.file` 寫不進 GAS 建的資料夾；手機每小時刷新 OAuth 權杖體驗差 |
| 選檔當下把原檔位元組存進 IndexedDB | iOS Safari 的 File 參照數天後會失效 |
| 縮圖在瀏覽器產生 | Apps Script 無影像處理能力 |
| 分類專屬欄位放 `Extra` JSON + Field_Schema | 不必改表結構；共用欄位留主表以利交叉篩選 |
| 本機資料鏡像＋增量同步，篩選在手機計算（V2.0-A2） | 切換篩選從每次 1–3 秒降到 6–19ms，離線也能完整瀏覽 |

### 檔案結構
```
backend/   Api.gs（路由） Auth.gs Config.gs Setup.gs Db.gs Gallery.gs Upload.gs
           Preview.gs Group.gs Batch.gs Restaurant.gs Place.gs Ai.gs Backup.gs Sync.gs
frontend/  index.html sw.js manifest.webmanifest css/app.css icons/
           js/ app.js（路由） api.js auth.js config.js data.js（本機鏡像＋同步＋本機查詢）
               geo.js（縣市/區域/店名正規化） idb.js media.js place.js store.js ui.js uploader.js
           js/views/ home.js gallery.js viewer.js upload.js restaurants.js settings.js ai.js
tests/     api-test.mjs（對實際部署後端的整合測試）
tools/     serve.mjs（本機伺服器） make-icons.mjs
.github/workflows/pages.yml（main → 根目錄、v2.0 → /beta/；build 與 deploy 分兩個 job）
```

---

## 4. 資料模型

### 4.1 Google Drive
```
My_Gallery_AI/
├─ 01_美食/ 02_名言金句/ 03_美圖/ 04_PPT/ 05_UI介面/ 06_旅遊/   ← 原始檔
│    └─ <組合名稱>_<ID片段>/                                   ← 組合子資料夾
├─ 90_縮圖/     <ID>_thumb.webp|jpg（長邊 480px）
├─ 91_預覽/     <ID>_preview.jpg（長邊 1600px）
├─ 99_系統備份/ DB_yyyyMMdd_HHmmss_<原因>
│    └─ 回收/   軟刪除的原檔、孤兒檔
└─ My_Gallery_AI_DB（Sheets）
```
- 檔名 `<ID>__<原始檔名>`；ID = `G` + 日期 + 隨機碼。資料夾以 ID 記在 Script Properties，改名不影響。

### 4.2 Google Sheets（Schema v5）
| 工作表 | 欄位／用途 |
|---|---|
| **Gallery** | ID, Category, Title, Original_File_ID, Thumbnail_File_ID, Preview_File_ID, Original_File_Name, Upload_Date, Event_Date, Country, City, Location, Tags, Rating(0–5), Is_Favorite, AI_Analysis(JSON), Description, Notes, Status(`active`/`pending_review`/`deleted`/`purged`), Extra(JSON), Field_Status(JSON), Mime_Type, Size, Width, Height, File_Hash, Upload_ID, Travel_ID, AI_Status, Created_At, Updated_At, Version, Deleted_At, Group_ID, Group_Order |
| **Groups** | ID, Title, Category, Folder_ID, Cover_Item_ID |
| **Categories** | 六大分類、Drive 資料夾、封面、Field_Schema、數量 |
| **Tags** | 標籤與使用次數 |
| **Travel / Travel_Days** | 旅遊主檔與每日行程（表已建，API/UI 未做） |
| **Settings** | 鍵值：白名單 email、ai_enabled、`data_epoch`（備份還原後更換，前端據此整份重抓） |
| **Upload_Log** | 上傳狀態機 `started → file_uploaded → registered`（或 `orphaned`），含 Session URI |

規則：日期欄先設純文字再寫入；`Version` 每次修改 +1（樂觀鎖）；`Field_Status` 記錄待確認欄位；所有寫入更新 `Updated_At`。

### 4.3 分類專屬欄位（Extra）
| 分類 | 欄位 |
|---|---|
| 美食 food | 店家名稱、食物名稱、食物類別、地址、區域、地圖位置、價格、個人評價；`rest_cover`（餐廳封面標記） |
| 名言 quote | 原始辨識文字（唯讀）、修正後文字、標題、關鍵句、含義、作者、出處 |
| 美圖 photo | 主體、場景、色彩、風格、圖片標籤（自然/風景/建築/人物/動物/攝影/藝術/設計） |
| PPT ppt | 簡報名稱、主題、用途、設計風格、配色、版面特色、參考價值 |
| UI ui | 產品名稱、產品類型、UI 分類（多選）、版面、配色、功能特色、值得參考之處 |
| 旅遊 travel | 景點名稱、第幾天、景點順序、交通方式、住宿 |

前端依 schema 自動產生表單（text / textarea / number / url / select / multiselect）。

### 4.4 前端 IndexedDB（v4）
`items`（Gallery 鏡像）、`meta`（categories、groups、lastSync、dataEpoch）、`queue`（上傳佇列）、`files`（待上傳原檔）、`thumbs`、`previews`。
`/beta/` 使用獨立資料庫 `my-gallery-ai-beta`，與正式版互不影響。

---

## 5. 後端 API（`backend/Api.gs`）

| 群組 | Action |
|---|---|
| 驗證 | `auth.login`、`settings.get` |
| 查詢 | `home`、`list`、`facets`、`get`、`sync`（完整／增量分頁，含刪除、Groups、Categories、serverTime、dataEpoch） |
| 編輯 | `update`（帶 Version）、`setCover`（分類封面）、`delete`、`restore`、`purge`、`trash` |
| 圖片 | `thumbs`、`preview`、`original`、`preview.missing`、`preview.build` |
| 上傳 | `upload.begin`、`upload.chunk`、`upload.status`、`upload.finish` |
| 備份 | `backup.create`、`backup.list`、`backup.restore` |
| AI | `ai.status`、`ai.setKey`、`ai.analyze`、`ai.diagnose`、`ai.title`、`ai.untitled` |
| 餐廳 | `restaurants`、`restaurant.items`、`restaurant.rename`、`restaurant.setCover` |
| 組合 | `groups.list`、`group.items`、`group.merge`、`group.ungroup`、`group.rename`、`group.setCover`、`group.suggestName` |
| 批次 | `items.delete`、`items.move` |
| 地點 | `place.lookup`（Gemini + Google 搜尋；無搜尋依據的結果丟棄；快取 6 小時） |

原則：只新增 API、不改既有 API 行為（舊版前端仍可運作）。

---

## 6. 功能規格與目前狀態

### 6.1 登入與安全 ✅
Google 登入 → 後端驗證簽章／aud／iss／效期／email 已驗證／白名單 → 30 天 session。過期或移出白名單即拒絕。

### 6.2 首頁
| 項目 | 狀態 |
|---|---|
| 搜尋欄、拍照／選圖快速按鈕、總數、六大分類封面卡、最新上傳、最近收藏、我的最愛 | ✅ |
| 分類封面（從檢視器「設為「分類」封面」） | ✅（無專用挑選介面 🟡） |
| 最近編輯、待確認資料、上傳佇列狀態區塊 | ⬜（V2.0-D） |

### 6.3 上傳（V2.0-B1 改為步驟式）
| 項目 | 狀態 |
|---|---|
| ① 選分類 → ② 照片（可移除、再加）→ ③ 填資料 → ④ 確認後才加入佇列 | ✅ |
| 相機、相簿多選、檔案；JPG/PNG/WEBP/HEIC/PDF/PPT/PPTX，單檔 ≤200MB | ✅ |
| 本機預覽、EXIF 拍攝日期、SHA-256、縮圖＋預覽圖、PDF 首頁縮圖 | ✅ |
| 4MB 分塊、斷網暫停／恢復續傳、指數退避重試、單項重試、清除未完成 | ✅ |
| 冪等與重複偵測（重複時可「查看」或「仍要上傳」） | ✅ |
| 美食「這是哪家店？」：最近收藏的店一點帶入縣市／區域／地址 | ✅ |
| 縣市按鈕選擇（最近＋常用、展開 22 縣市、海外自填）；區域依縣市列出 | ✅ |
| 合併成一組、上傳後自動 AI（只填空白欄位） | ✅ |
| 草稿存 IndexedDB（照片與資料），關閉 App 後可恢復；首頁提示繼續／捨棄 | ✅（b4） |
| ④ 確認頁「儲存草稿」按鈕 | ✅（b4） |
| ⑤ 完成階段狀態（準備／上傳中／圖片完成／資料登記完成／AI 分析中／完成）；「待完成登記」重試；完成後「查看／繼續新增／編輯」 | ✅（b4） |
| 拖曳排序、指定封面照片 | ⬜ |
| 並行上傳數、分塊大小實測優化 | ⬜ |

### 6.4 圖庫與瀏覽
| 項目 | 狀態 |
|---|---|
| 大縮圖 2 欄／小縮圖 3 欄／列表；電腦自動加欄；整齊方格不變形 | ✅ |
| 卡片：標題、日期、星級、最愛、待確認徽章；組合疊卡＋張數 | ✅ |
| 每頁 40 筆＋載入更多；只載縮圖 | ✅ |
| 篩選與排序在手機本機計算（離線可用） | ✅ |
| 瀑布流切換 | ⬜（V2.0-D） |
| 檢視器：縮圖 → 1600px 預覽 → 放大才載原圖；左右滑、雙指縮放、雙擊放大、返回鍵關閉；預載前後各一張 | ✅ |
| 檢視器操作：編輯、星級、最愛、下載原檔、刪除、AI 分析、設為分類封面、設為店名封面；組合：瀏覽整組／設封面／改名／移出 | ✅ |

### 6.5 搜尋與篩選 ✅
分類、關鍵字（多字 AND，含 Extra 全欄位）、星級（N 星以上）、最愛、國家、縣市、年份、事件日期區間、上傳日期區間、標籤（多選 AND）。排序：最新／最舊／最高星級／事件日期。條件寫入網址參數。

### 6.6 編輯與同步
| 項目 | 狀態 |
|---|---|
| 所有欄位可人工修改、可標記待確認 | ✅ |
| Version 衝突 → 「覆蓋」或「載入最新版本」 | ✅ |
| 本機鏡像＋增量同步（重疊 2 分鐘、Version 判斷新舊、同步刪除、dataEpoch 變更整份重抓）；時機：開 App／回前景／恢復網路／每 5 分鐘 | ✅ |
| 頂部同步狀態：已同步／更新中／離線／同步失敗（點擊重試） | ✅ |
| 離線編輯佇列（outbox）＋衝突選擇 | ⬜（A-5） |
| 最近使用的標籤／縣市／店家、從既有收藏複製資料、批次編輯欄位 | ⬜（V2.0-B） |
| 編輯頁分區卡片、可摺疊 | ⬜（V2.0-D） |

### 6.7 頁面切換（V2.0-A1）✅
每次換頁建立新容器；`navSeq` 丟棄過期渲染；`AbortController` 取消舊請求；先畫框架再填資料；API 逾時（讀取 30 秒、圖片 60 秒、其他 330 秒）；記住篩選與捲動位置。實測連續快速切換 10 次無殘留。

### 6.8 組合（多張合併成一組）✅
上傳時合併或圖庫選取合併（同分類）；檔案搬入子資料夾；疊卡顯示；設封面、改名（同步改 Drive 資料夾名）、移出。

### 6.9 圖庫批次操作 ✅
選取模式：合併、移動（其他分類／既有組合／新組合／移出組合，Drive 同步搬移）、AI 取名、刪除。

### 6.10 美食餐廳
| 項目 | 狀態 |
|---|---|
| 依「正規化店名＋縣市」即時整合成餐廳卡（不另存資料表） | ✅ |
| 卡片：封面、店名、縣市、區域、餐點類型、吃過的餐點、平均評分、照片數、最近日期、地址、地圖 | ✅ |
| 篩選：縣市 → 區域、類型（只列所選縣市內有的）、關鍵字；排序：最近／評分／照片數；空結果提示＋清除篩選 | ✅ |
| 整店改名／改地址（一次更新所有照片） | ✅ |
| 餐廳封面（指定優先，否則評分最高） | ✅ |
| 查地址（place.lookup，同名分店最多 4 間，使用者選了才填） | ✅ |
| 批次 AI 整理所有美食照片 | ✅ |
| **餐廳主檔**（電話、營業時間、網站、Google Maps、個人備註） | ⬜（V2.0-C） |
| **多次用餐紀錄**（每次日期、餐點、價格、評分分開） | ⬜（V2.0-C） |
| 照片類型分頁：全部／餐點／菜單／店面／環境／網路參考；排序、單張刪除 | ⬜（V2.0-C） |
| 搜尋網路資料（菜單、招牌、店面、介紹），預覽後才加入；只存連結與來源，不擅自下載受版權圖片 | ⬜（V2.0-C） |

> V2.0-C 資料模型須先評估：**不可把既有 Group 直接當成餐廳主檔**，以免破壞其他分類的組合功能。建議新增 `Restaurants`、`Visits` 工作表＋Gallery.Extra 指向，並提出 Schema v6 變更文件。

### 6.11 AI（Gemini）
| 項目 | 狀態 |
|---|---|
| 金鑰後端保存，存前先 ListModels 驗證；自動挑模型＋前 5 名備用 | ✅ |
| 分類專屬提示詞，只輸出 JSON＋每欄信心分數；不可編造規則 | ✅ |
| 信心 <0.7 待確認；地點/日期/店名/地址/作者/出處/景點 <0.9 一律待確認 | ✅ |
| 確認畫面逐欄勾選；上傳後自動只填空白欄位 | ✅ |
| 503/500 重試換模型、429 提示、`ai.diagnose` | ✅ |
| AI 取名、組合命名、組合分析帶入、查地址、美食批次整理 | ✅ |
| 自動建議分類、相似圖片、可能重複的店家、自動整理待確認資料 | ⬜（V2.0-D） |

### 6.12 設定 ✅
帳號／登出（清除本機鏡像）、AI 金鑰設定／更換／停用、回收筒、立即備份、從備份還原、補做預覽圖、清除本機圖片快取、開啟 Drive／Sheets、App 與後端版本、「有新版本・立即更新」。

### 6.13 刪除、回收筒、備份 ✅
軟刪除（原檔移到 `回收/`）→ 回收筒還原或永久刪除；每日 03:00 自動備份保留 30 份；還原前先備份，還原後 `data_epoch` 更換。

### 6.14 V1 原始需求中尚未實作
| 項目 | 狀態 |
|---|---|
| 名言文字卡片美化（簡約/文青/商務/雜誌/深色；字體、顏色、背景、位置） | ⬜ |
| 旅遊紀錄：多張整合成一趟、每日行程、景點順序、旅遊卡片 | ⬜（表已建） |
| PPT/PPTX 每頁轉縮圖 | 🟡 只有首頁 |

---

## 7. 開發路線（接下來要做的事，依優先順序）

### V2.0-A 收尾：速度與穩定性
- **A-4 圖片快取強化**：縮圖失敗自動重試（指數退避、重新進入畫面時重試）；縮圖／預覽記錄大小＋最後使用時間＋分類；容量上限（例：縮圖 150MB、預覽 300MB）超過先清最久未用的預覽；設定頁顯示各分類用量並可清除指定分類。
- **A-5 離線編輯佇列**：星級、最愛、標題、欄位寫入 `outbox`（含原 Version），恢復網路依序送出；CONFLICT 不覆蓋、讓使用者選擇；刪除／合併／移動／AI 離線時停用。

### V2.0-B 收尾：上傳及編輯體驗
- ~~草稿存 IndexedDB、儲存草稿、⑤ 完成階段、待完成登記~~（b4 完成）
- 照片拖曳排序、設定封面。
- 店家智慧搜尋顯示照片數與最後去過日期；同名店以縣市＋地址區分。
- 編輯頁：最近使用的標籤／縣市／店家、從既有收藏複製、批次編輯。
- 只更新有變更的欄位。

### V2.0-C：美食收藏升級
餐廳主檔、多次用餐紀錄、照片類型分頁、菜單管理、網路參考資料（第 6.10 節）。**先提 Schema v6 變更文件與舊資料相容方案，確認後才動工。**

### V2.0-D：介面與 AI
首頁（最近編輯、待確認、佇列狀態）、圖庫（瀑布流）、美食頁、編輯頁分區卡片摺疊；AI 智慧建議、相似圖片、重複店家。設計：藍色主色、白／淺灰背景、圓角卡片、單手操作，參考 Google Photos / Pinterest / Notion 概念但不抄襲品牌介面。

### 之後
名言文字卡片、旅遊紀錄、PPT 每頁縮圖、V2.0 合併回 `main`（合併時清除舊 localStorage 快取 `mg_c_*`、正式後端改用新部署）。

---

## 8. 開發與部署流程

### 分支與環境
| 環境 | 前端 | 後端 |
|---|---|---|
| 正式 | `main` → `https://<帳號>.github.io/my-gallery-ai/` | 正式部署（V2.0 合併前不動） |
| 測試 | `v2.0` → `/beta/`（標題「My Gallery β」、橘色「測試版」標籤、獨立 IndexedDB） | beta 專用部署（同一網址原地更新） |
| 本機 | `node tools/serve.mjs`（localhost:8080） | 同 beta |

部署網址 ID 寫在 `frontend/js/config.js`。測試使用正式 Sheets／Drive 資料，所以後端新增功能只能「新增 API」，不能改壞既有行為。

### 每次修改的步驟
1. 修改前確認在 `v2.0` 分支；重大修改前打 tag。
2. 改前端 → 同步更新 `frontend/sw.js` 的 `VERSION` 與 `js/config.js` 的 `APP_VERSION`（例：sw.js `v2.0.0-b4`、config.js `2.0.0-b4`）。
3. 改後端 → 更新 `backend/Config.gs` 的 `VERSION`；`clasp push -f` 後以 `clasp create-deployment -i <beta 部署 ID>` 原地更新。
4. Commit 訊息格式：`feat(v2.0-b4): 說明`／`fix(...)`；push `v2.0` 觸發 Pages。
5. 驗證：`gh run list` 看 Pages 成功、`clasp list-deployments` 看後端版本；手機設定頁確認版本號。
6. 在 `docs/V2.0-A_PLAN.md` 進度紀錄補上：修改檔案、資料庫／API 是否變更、測試結果、尚未測試項目。

### 每階段交付內容
修改檔案清單、修改內容、新增功能、資料庫是否調整、API 是否調整、測試結果、未解決問題、版本號、GitHub Pages 與 GAS 部署方式。

---

## 9. 驗收測試清單

| 類別 | 項目 |
|---|---|
| 手機效能 | 第一次／第二次開啟、慢速網路、斷網、恢復網路、已看過的圖庫離線開啟、大量圖片快速滑動 |
| 頁面切換 | 首頁↔圖庫↔美食↔最愛↔設定、連續快速切換、手機返回鍵；iPhone Safari、Android Chrome、PWA 模式 |
| 上傳 | 單張、多張、大檔、途中斷網、途中關閉 App、恢復上傳、填完資料離開、草稿恢復、圖片成功但登記失敗 |
| 美食 | 同店多次用餐、一次多張、菜單、網路參考照片、編輯既有店家、改縣市、同名不同分店、刪除單張 |
| 同步 | 另一裝置修改／刪除／還原／永久刪除後增量同步、組合改名、備份還原後整份重抓、同一秒兩筆修改不遺漏、編輯衝突 |
| 資料安全 | 舊資料筆數一致、舊照片顯示、舊組合正常、回收筒還原、備份還原、多裝置同步 |
| AI | 未設定時手動收藏正常；AI 結果不覆蓋已填欄位；不確定資料標記待確認 |

已通過紀錄見 `docs/TEST_REPORT_V1.0.md`（V1.0-a 31 項）與 `docs/V2.0-A_PLAN.md` 第 7 節。

---

## 10. 已知限制

- Apps Script 單次執行 6 分鐘、回應大小有限：原檔 >40MB 只能下載不能在 App 內顯示。
- 圖片經 GAS 以 base64 轉送，速度受限（已用縮圖／預覽圖快取緩解）。
- Sheets 當資料庫，數萬筆時讀取變慢（目前 CacheService 快取整張表；前端增量同步減少讀取）。
- Gemini 免費額度有限，批次 AI 可能遇到 429；`AQ.` 開頭金鑰曾無回應，建議用 `AIza` 開頭。
- OAuth 同意畫面為「測試中」時，Google 登入約 7 天需重新授權（App session 為 30 天）。
- PWA 很少完全關閉：已加入回前景檢查新版、SW 下載時加 `?v=版本` 略過 CDN 快取、「立即更新」按鈕。

---

## 11. 相關文件

| 文件 | 內容 |
|---|---|
| `PROJECT_INSTRUCTIONS.md` | V1 原始需求（完整原文） |
| `Upgrade Roadmap V2.0.md` | V2 升級需求（完整原文） |
| `docs/ARCHITECTURE.md` | V1 架構與資料表設計提案 |
| `docs/SETUP.md` | 首次設定：GitHub、Google Cloud OAuth、Apps Script API |
| `docs/SYSTEM_OVERVIEW.md` | V1.3.1 時點的系統總覽 |
| `docs/V2.0-A_PLAN.md` | V2.0 程式碼審查、修改計畫、逐版進度紀錄 |
| `docs/TEST_REPORT_V1.0.md` | V1.0 測試報告 |
