/**
 * sync.ts 的單元測試，只測定義檔解析與規劃邏輯，不呼叫 GitHub。
 *
 * 執行：node --test labels/sync.test.ts
 */

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, test } from "node:test";
import { fileURLToPath } from "node:url";

import {
  DefinitionError,
  compareVersion,
  loadDefinition,
  parseDefinition,
  planRepo,
} from "./sync.ts";
import type {
  Definition,
  ExistingLabel,
  LabeledItem,
  RepoPlan,
} from "./sync.ts";

const definitionPath = fileURLToPath(new URL("./labels.json", import.meta.url));

const DEFINITION: Definition = {
  active: [
    {
      name: "bug",
      color: "d73a4a",
      description: "Something isn't working",
      aliases: [],
    },
    {
      name: "enhancement",
      color: "a2eeef",
      description: "New feature or request",
      aliases: ["type:feature"],
    },
  ],
  retired: [
    { name: "議題類別::技術議題", conversion: "issue-type", issueType: "Task" },
    { name: "變更類型:docs", conversion: "delete" },
  ],
};

const BUG: ExistingLabel = {
  name: "bug",
  color: "d73a4a",
  description: "Something isn't working",
};
const ENHANCEMENT: ExistingLabel = {
  name: "enhancement",
  color: "a2eeef",
  description: "New feature or request",
};

const label = (name: string): ExistingLabel => ({
  name,
  color: "ededed",
  description: "",
});
const issue = (number: number, type?: string): LabeledItem => ({
  number,
  type: type ? { name: type } : null,
});
const pr = (number: number): LabeledItem => ({ number, pull_request: {} });

function plan(
  existing: ExistingLabel[],
  items: Record<string, LabeledItem[]> = {},
  remove = false,
): RepoPlan {
  return planRepo(
    "o/r",
    DEFINITION,
    existing,
    (name) => items[name] ?? [],
    remove,
  );
}

const kinds = (result: RepoPlan): string[][] =>
  result.actions.map((action) => [action.kind, action.label]);

describe("定義檔", () => {
  test("本儲存庫的定義檔有效", () => {
    const definition = loadDefinition(definitionPath);
    assert.equal(definition.active.length, 10);
    assert.equal(definition.retired.length, 17);
  });

  test("名稱不分大小寫，重複時拒絕", () => {
    const data = {
      labels: [
        { name: "bug", status: "active", color: "ffffff", description: "" },
        { name: "BUG", status: "retired", conversion: "delete" },
      ],
    };
    assert.throws(() => parseDefinition(data), DefinitionError);
  });

  test("轉屬性後刪除必須指定議題類型", () => {
    const data = {
      labels: [{ name: "x", status: "retired", conversion: "issue-type" }],
    };
    assert.throws(() => parseDefinition(data), DefinitionError);
  });

  test("JSON Schema 是有效的 JSON", () => {
    JSON.parse(
      readFileSync(new URL("./labels.schema.json", import.meta.url), "utf8"),
    );
  });
});

describe("規劃", () => {
  test("缺少的標籤會新增", () => {
    assert.deepEqual(kinds(plan([])), [
      ["create", "bug"],
      ["create", "enhancement"],
    ]);
  });

  test("一致時無差異，顏色不分大小寫", () => {
    assert.deepEqual(
      kinds(plan([{ ...BUG, color: "D73A4A" }, ENHANCEMENT])),
      [],
    );
  });

  test("顏色或說明不同時更新", () => {
    assert.deepEqual(kinds(plan([label("bug"), ENHANCEMENT])), [
      ["update", "bug"],
    ]);
  });

  test("只有別名時改名", () => {
    const result = plan([BUG, label("type:feature")], {
      "type:feature": [issue(1), pr(2)],
    });
    assert.deepEqual(kinds(result), [["rename", "type:feature"]]);
    assert.equal(result.actions[0].newName, "enhancement");
    assert.equal(result.actions[0].detail, "議題 1、PR 1");
  });

  test("新名稱與別名同時存在時列為衝突", () => {
    assert.deepEqual(kinds(plan([BUG, ENHANCEMENT, label("type:feature")])), [
      ["conflict", "type:feature"],
    ]);
  });

  test("未加 --remove 時停用的標籤只列為略過", () => {
    const result = plan([BUG, ENHANCEMENT, label("變更類型:docs")]);
    assert.deepEqual(kinds(result), [["skip", "變更類型:docs"]]);
  });

  test("轉屬性後刪除：已有類型不覆蓋，PR 不設定類型", () => {
    const items = {
      "議題類別::技術議題": [issue(3), issue(1, "Bug"), pr(2), issue(5)],
    };
    const result = plan(
      [BUG, ENHANCEMENT, label("議題類別::技術議題")],
      items,
      true,
    );
    const setType = result.actions.filter(
      (action) => action.kind === "set-type",
    );
    assert.deepEqual(
      setType.map((action) => [action.number, action.issueType]),
      [
        [3, "Task"],
        [5, "Task"],
      ],
    );
    assert.deepEqual(result.actions.at(-1)?.kind, "delete");
  });

  test("定義檔以外的標籤不處理", () => {
    const existing = [
      BUG,
      ENHANCEMENT,
      label("dependencies"),
      label("javascript"),
      label("type:chore"),
    ];
    assert.deepEqual(kinds(plan(existing, {}, true)), []);
  });
});

test("版本比較", () => {
  assert.ok(compareVersion([26, 0, 0], [26, 0, 0]) === 0);
  assert.ok(compareVersion([25, 9, 0], [26, 0, 0]) < 0);
  assert.ok(compareVersion([2, 89, 0], [2, 40, 0]) > 0);
});
