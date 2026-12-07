# .github

TWSilverJ 組織依 [ProjectWorkflow](https://github.com/TWSilverJ/ProjectWorkflow) 規範的實作，作為組織內所有專案共同遵守的規則。

## 用途

本儲存庫提供：

- **組織預設的範本**：議題範本與 PR 範本。
- **標籤**：標籤定義檔，以及把標籤套用到各儲存庫的同步腳本。
- **發版流程**：發版時建立 release，再由負責人以同步腳本把標籤套用到組織內所有未封存的儲存庫。

其中發版流程尚未提供，說明會在項目完成時補上。

## 與 ProjectWorkflow 的關係

ProjectWorkflow 是規範，本儲存庫是規範的實作。

- 規範與實作衝突時，以規範為準。
- 範本與標籤的調整，從本儲存庫的議題開始。
- 需要修改規範時，先在 ProjectWorkflow 處理，再調整本儲存庫。

## 新儲存庫的導入步驟

1. **範本**：儲存庫不自帶議題範本與 PR 範本時，會自動套用本儲存庫的範本，不需要額外操作。
2. **標籤**：由負責人以同步腳本，把標籤套用到新的儲存庫，見「[標籤](#標籤)」的指定單一儲存庫。
3. **Dependabot**：使用 Dependabot 時，複製 [`templates/dependabot.yml`](templates/dependabot.yml) 調整，見「[Dependabot 範本](#dependabot-範本)」。

## 範本

組織預設的議題範本與 PR 範本，放在 `.github/`：

- `ISSUE_TEMPLATE/`：一般議題、需求議題、問題回報、資訊安全四個議題範本，以及 `config.yml`。需求議題設定議題類型 Feature，問題回報與資訊安全設定 Bug。
- `pull_request_template.md`：PR 範本。

### 來源

範本依 ProjectWorkflow 規範撰寫，由本儲存庫維護正本。範本只在本儲存庫修改。

初版取自 ProjectWorkflow 的 commit [82a52b4](https://github.com/TWSilverJ/ProjectWorkflow/tree/82a52b4/.github)。

### 套用條件

儲存庫中不存在以下資料夾與檔案時，才會套用本儲存庫的範本。議題範本與 PR 範本分開判斷：

- **議題範本**：儲存庫中沒有 `.github/ISSUE_TEMPLATE/` 資料夾。
- **PR 範本**：儲存庫的根目錄、`.github/`、`docs/` 中，都沒有 `pull_request_template.md` 檔案或 `PULL_REQUEST_TEMPLATE/` 資料夾。

議題範本是全有或全無：儲存庫只要有 `.github/ISSUE_TEMPLATE/` 資料夾，即使其中只有一個範本或只有 `config.yml`，本儲存庫的議題範本就全部不套用。

### 更新方式

範本依以下順序更新：

1. 調整會改變範本應包含的內容時，先在 ProjectWorkflow 合併規範的變更。
2. 在本儲存庫建立議題，說明要調整的範本。
3. 修改範本，以 PR 提交，合併後生效。

## 標籤

以一份標籤定義檔集中管理標籤，由負責人以同步腳本套用到組織內的儲存庫。標籤的使用規則以 ProjectWorkflow 的 [`spec/labels.md`](https://github.com/TWSilverJ/ProjectWorkflow/blob/main/spec/labels.md) 為準。

| 檔案                                                     | 內容                                     |
| -------------------------------------------------------- | ---------------------------------------- |
| [`labels/labels.json`](labels/labels.json)               | 標籤定義檔。                             |
| [`labels/labels.schema.json`](labels/labels.schema.json) | 定義檔的 JSON Schema，供編輯器檢查格式。 |
| [`labels/sync.ts`](labels/sync.ts)                       | 同步腳本。                               |
| [`labels/sync.test.ts`](labels/sync.test.ts)             | 同步腳本的單元測試。                     |

### 定義檔

`labels` 陣列中的每個標籤有兩種狀態：

- **使用中（`active`）**：同步到各儲存庫的標籤，欄位為 `name`、`color`（6 位十六進位色碼，不含 `#`）、`description`、`aliases`（別名，可省略）。
- **停用（`retired`）**：要從各儲存庫移除的標籤，欄位為 `name`、`conversion`（轉換方式），轉屬性後刪除時另有 `issueType`。

目前使用中的是 GitHub 預設標籤 10 個，維持原名、顏色與英文說明；停用的是 `議題類別::*` 6 個與 `變更類型:*` 11 個。

定義檔只管理列出的標籤。定義檔以外的標籤，例如 Dependabot 自動建立的 `dependencies` 與生態系標籤，同步與移除都不處理。

### 轉換方式

| 方式         | 定義方式                                                     | 結果                                                                                                      |
| ------------ | ------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------- |
| 改名         | 在使用中的標籤加上舊名稱為 `aliases`。                       | 儲存庫有別名、沒有新名稱時，把別名改成新名稱，已貼的議題與 PR 跟著變。                                    |
| 轉屬性後刪除 | 停用，`conversion` 為 `issue-type`，`issueType` 為議題類型。 | 貼有該標籤、尚未設定類型的議題（含已關閉）設定為指定的類型，再刪除標籤。已有類型的議題不覆蓋，PR 不處理。 |
| 刪除         | 停用，`conversion` 為 `delete`。                             | 直接刪除標籤，GitHub 會從所有議題與 PR 移除。                                                             |

- 新名稱與別名同時存在、或多個別名同時存在時，無法自動合併，腳本列為「衝突」並略過，需要在議題中說明遷移方式後手動處理。
- 議題設定類型失敗時，不刪除該標籤，避免資訊遺失。
- 刪除標籤會從所有議題與 PR 移除，視為無法復原。以同名重新建立標籤時，GitHub 可能讓原本貼過的議題重新出現該標籤，但這不是正式的復原方式，不可依賴；停用的標籤刪除後，不要再建立同名標籤。
- 設定議題類型會在議題時間軸留下紀錄，並通知訂閱者。
- 剛貼上或移除標籤後，GitHub 的查詢結果可能延遲數十秒才反映，試跑的議題數也會跟著延遲。正式轉換前，避免同時調整相關議題的標籤。

### 執行同步

需要：

- [Node.js](https://nodejs.org/) 26 LTS 以上。腳本以 TypeScript 撰寫，由 Node.js 內建的型別剝除直接執行，不需要編譯，也不需要 `npm install`；只使用 Node.js 內建模組。
- [GitHub CLI](https://cli.github.com/) 2.40.0 以上，並以 `gh auth login` 登入有權限的帳號。

腳本所有的 API 都經 `gh api` 呼叫，使用執行者自己的 gh 登入，不讀取、不保存權杖。Windows、Linux、macOS 都可以執行。

```sh
# 試跑：只新增、更新使用中的標籤，列出差異，不做任何變更
node labels/sync.ts

# 試跑：連同停用的標籤，列出要設定的議題類型與要刪除的標籤
node labels/sync.ts --remove

# 確認差異後，加上 --apply 正式套用
node labels/sync.ts --remove --apply

# 指定單一儲存庫，例如新建立的儲存庫；可以重複指定
node labels/sync.ts --repo TWSilverJ/<儲存庫>
```

| 參數                   | 說明                                                                       |
| ---------------------- | -------------------------------------------------------------------------- |
| `--org <組織>`         | 同步組織內所有未封存的儲存庫，預設 `TWSilverJ`。封存的儲存庫為唯讀，略過。 |
| `--repo <擁有者/名稱>` | 只同步指定的儲存庫，可以重複指定，不能與 `--org` 同時使用。                |
| `--remove`             | 處理停用的標籤。未加上時，停用的標籤列為「略過」。                         |
| `--apply`              | 正式套用。未加上時只試跑。                                                 |
| `--definition <檔案>`  | 使用其他定義檔，預設為 `labels/labels.json`。                              |
| `-h`、`--help`         | 顯示說明。                                                                 |

試跑會依儲存庫列出新增、更新、改名、設定類型、刪除、略過與衝突的項目，以及受影響的議題與 PR 數量。結束代碼：`0` 完成、`1` 發生錯誤、`2` 有衝突。

正式套用依改名、更新、新增、設定類型、刪除的順序進行。執行前一定要先試跑，確認差異後再加上 `--apply`。

### 維護規則

1. 標籤的增減先在 ProjectWorkflow 修改 `spec/labels.md`，再在本儲存庫建立議題。
2. 修改 `labels/labels.json`，以 PR 提交。
3. 新增標籤時，先發布包含該標籤的版本並同步到各儲存庫，再合併使用它的範本。
4. 改名只在語意不變時使用；別名只增加不移除，讓落後多個版本的儲存庫也能直接升級。語意改變時，新增標籤，並把舊標籤標為停用。
5. 停用的標籤在各儲存庫都已移除後，仍保留在定義檔中，讓落後的儲存庫或之後誤建的同名標籤也能移除。
6. 合併與拆分無法由同步自動處理，需要時在議題中說明既有議題的遷移方式。

修改腳本後，執行單元測試：

```sh
node --test labels/sync.test.ts
```

## Dependabot 範本

[`templates/dependabot.yml`](templates/dependabot.yml) 是 Dependabot 的設定範例。Dependabot 的設定無法由本儲存庫統一提供，各儲存庫複製到 `.github/dependabot.yml` 後調整。

- 不設定 `labels`，保留 Dependabot 預設的 `dependencies` 與生態系標籤，標示由工具產生的 PR。
- 以 `commit-message.prefix` 讓 commit 訊息與 PR 標題以 `build: ` 開頭，符合 ProjectWorkflow 的類型清單。
- 不設定 `include: "scope"`，類型之後不加範圍。
- 有開發相依套件的生態系，例如 npm，另外設定 `prefix-development`。

## 發版流程

> [!NOTE]
> 尚未提供。

發版時建立 release，再由負責人以同步腳本，把該版本的標籤套用到組織內所有未封存的儲存庫。
