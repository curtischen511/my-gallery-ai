# 階段報告範本

> 由 Agent A 在每個版本交付時撰寫，存成 `AI_TEAM/reports/<版本>-report.md`，並在對話中摘要給使用者。
> 對應 Upgrade Roadmap 第十三節的十項交付要求，加上 B、C 審查結果。

---

```markdown
# <版本> 階段報告

- 日期：YYYY-MM-DD
- 分支／commit：v2.0 @ <commit 或「尚未提交」>
- 對應提案：AI_TEAM/proposals/<檔名>（批准紀錄 D-XXX）
- 狀態：開發完成待審查／審查完成待部署／已部署待手機驗收／驗收完成

## 1. 修改檔案清單
| 檔案 | 新增／修改／刪除 | 行數變化 |
|---|---|---|

## 2. 修改內容
每個檔案做了什麼（白話＋技術重點）。

## 3. 新增功能（使用者看得到的變化）

## 4. 資料庫是否調整
Sheets 工作表／欄位／Settings 鍵／Extra 鍵／IndexedDB：無／有（附批准紀錄 D-XXX）

## 5. API 是否調整
新增 action／既有 action 行為變更（應為無）／是否需要重新部署後端

## 6. 測試結果
| 項目 | 方式 | 結果 |
|---|---|---|
- 使用正式資料的測試：筆數、測試資料名稱、已刪除（附確認結果）
- 未測試項目與原因

## 7. 審查結果
| 審查者 | 結論 | 🔴 | 🟠 | 🟡 | 檔案 |
|---|---|---|---|---|---|
| B 使用者體驗 | | | | | reviews/... |
| C 技術 | | | | | reviews/... |

### A 對審查意見的處理
| 意見 | 處理（已修正／延後並記錄 D-XXX／不修正與理由） |
|---|---|

## 8. 尚未解決的問題（已知問題）

## 9. 版本號
- 前端：sw.js `VERSION` ＝ / config.js `APP_VERSION` ＝
- 後端：Config.gs `VERSION` ＝（是否需要部署）
- Schema：v?

## 10. 部署方式（由使用者執行）
GitHub Pages（測試版 /beta/）：
! cd "/c/Claude製作/My Gallery AI｜AI 智慧圖片收藏管理系統(claude)" && git add -A && git commit -m "..." && git push origin v2.0

GAS（只有後端有修改時）：
! cd ".../backend" && clasp push -f && clasp create-deployment -i <beta 部署 ID，見 frontend/js/config.js> -d "<版本>"

部署後確認：gh run list --branch v2.0 -L 3、clasp list-deployments

## 11. 請在手機上確認
1. 具體步驟與預期結果

## 12. 需要使用者決定的事
## 13. 下一步建議
```

---

## 撰寫原則

1. 測試結果寫實際做了什麼、看到什麼；「應該可以」不算測試。
2. 失敗與未測放在明顯位置，不藏在表格最後。
3. 部署指令中不放任何金鑰或個資（repo 為公開）。
4. 對話中給使用者的摘要以「結果 → 需要你做的事」為主，細節留在報告檔。
