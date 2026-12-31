import type { AdvisorThread } from "@aidc/shared";
import { describe, expect, it } from "vitest";
import { shownThreads } from "../src/threads.ts";

const thread = (n: number, openProposals = 0): AdvisorThread => ({
  id: `t${n}`,
  title: `相談${n}`,
  createdAt: "",
  updatedAt: "",
  messageCount: 1,
  openProposals,
  state: "idle",
  stateDetail: "",
});
const ids = (l: AdvisorThread[]) => l.map((t) => t.id);

describe("相談役のスレッドの一覧（Q134）", () => {
  it("5件までは、すべてをもとの順に出す", () => {
    expect(ids(shownThreads([1, 2, 3, 4, 5].map((n) => thread(n))))).toEqual(["t1", "t2", "t3", "t4", "t5"]);
  });
  it("6件目からは隠すが、開いているものと、確認待ちの案があるものは出す", () => {
    const list = [1, 2, 3, 4, 5, 6, 7, 8, 9].map((n) => thread(n, n === 9 ? 1 : 0));
    expect(ids(shownThreads(list))).toEqual(["t1", "t2", "t3", "t4", "t5", "t9"]);
    expect(ids(shownThreads(list, "t7"))).toEqual(["t1", "t2", "t3", "t4", "t5", "t7", "t9"]);
  });
});
