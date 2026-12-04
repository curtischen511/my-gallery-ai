# 前置設定（使用者需完成一次）

開發 V1.0 前，請完成以下三項，並把結果（Client ID、GitHub 帳號名稱）告訴 Claude。

## 1. GitHub 帳號與 Pages

1. 準備一個 GitHub 帳號（已有可略過）。
2. 前端網址會是 `https://<您的帳號>.github.io/my-gallery-ai/`。
3. 本機尚未安裝 GitHub CLI。請安裝後登入（在 Claude Code 輸入）：
   - `! winget install --id GitHub.cli`
   - 重新開啟終端機後：`! gh auth login`

> Repo 可設為 Private，但 GitHub Pages 對 Private repo 需付費方案；
> 前端程式碼不含任何金鑰或個人資料（資料都在您的 Google Drive），設為 Public 是安全的。

## 2. Google Cloud OAuth Client ID

1. 開啟 https://console.cloud.google.com/ → 建立專案，名稱 `My Gallery AI`。
2. 「API 和服務 → 程式庫」啟用：**Google Drive API**。
3. 「API 和服務 → OAuth 同意畫面」：
   - User Type：**外部**
   - 應用程式名稱：My Gallery AI，填入您的 email
   - 範圍：加入 `.../auth/drive.file`、`openid`、`email`
   - 測試使用者：加入您自己的 Google 帳號
   - 發布狀態維持「測試中」即可（僅自己使用）
4. 「API 和服務 → 憑證 → 建立憑證 → OAuth 用戶端 ID」：
   - 應用程式類型：**網頁應用程式**
   - 已授權的 JavaScript 來源：
     - `https://<您的帳號>.github.io`
     - `http://localhost:8080`（本機開發用）
5. 複製產生的 **用戶端 ID**（`xxxx.apps.googleusercontent.com`）。這不是機密，可以放在前端。

> 注意：「測試中」狀態的授權約每 7 天需重新登入一次。若覺得麻煩，之後可申請發布
> （`drive.file` 屬非敏感範圍，通常不需 Google 審查）。

## 3. Apps Script API 權限

開啟 https://script.google.com/home/usersettings → 將「Google Apps Script API」設為 **開啟**
（clasp 從本機推送程式碼需要）。
