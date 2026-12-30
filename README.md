# JP2028

自用的離線行程 App（可加入 iPhone 主畫面的網頁）。

**這裡只有空殼程式。** 行程和照片放在「行程包」檔案裡，由使用者匯入，只存在自己的裝置上。
使用者寫的註釋、連結和票證截圖也一樣，只在裝置和自己匯出的備份裡；備份沒有加密。
這個儲存庫是公開的，請不要提交行程包、KML、地圖代碼、站名對照、真實地名、時間、照片或截圖。

App 只在使用者按下按鈕時連外：「檢查地圖更新」讀取行程包裡記下的自建地圖，其餘是開啟 Google 地圖、乗換案内或使用者自己加的連結。

## 結構

| 路徑 | 內容 |
|---|---|
| `index.html`、`css/`、`js/` | App 本體，沒有外部套件，也不需要建置 |
| `sw.js` | 把 App 存進裝置，之後離線也能開 |
| `js/mymap.js` | 讀自建地圖的 KML、比對更動；地點編號的規則和 `tools/build_pack.py` 相同，要一起改 |
| `tools/build_pack.py` | 把自建地圖的 KML、地圖代碼和乗換案内用的站名對照做成行程包（需要 Pillow、NumPy） |
| `tools/build_pdf.mjs` | 從行程包做出手機尺寸的 PDF 備援（需要 Playwright） |
| `tests/` | 測試，使用假行程 |

## 修改後

```sh
node tools/stamp.mjs              # 更新版本號，裝置才會收到新版
node --test tests/unit.test.mjs   # 單元測試
node tests/e2e.mjs                # 模擬 iPhone 走一遍流程（需要 Playwright）
```

## 發布

GitHub Pages 從 `main` 的根目錄發布。
