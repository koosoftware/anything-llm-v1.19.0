/* eslint-env jest */
jest.mock("../../utils/prisma", () => ({
  workspace_chats: {
    groupBy: jest.fn(),
    count: jest.fn(),
    deleteMany: jest.fn(),
  },
}));
jest.mock("../../utils/helpers/chat/responses", () => ({
  safeJSONStringify: JSON.stringify,
}));

const { workspace_chats: table } = require("../../utils/prisma");
const { WorkspaceChats } = require("../../models/workspaceChats");

const before = new Date("2026-12-30T00:00:00Z");
const cutoff = new Date("2026-12-31T00:00:00Z");
const after = new Date("2026-12-31T01:00:00Z");

// Small in-memory table that applies the same filters as the real queries.
let rows;
const row = (id, workspaceId, api_session_id, lastUpdatedAt) => ({
  id,
  workspaceId,
  api_session_id,
  lastUpdatedAt,
});
const matches = (where) => (r) =>
  r.workspaceId === where.workspaceId &&
  where.api_session_id.in.includes(r.api_session_id);
const ids = () => rows.map((r) => r.id);

beforeEach(() => {
  jest.clearAllMocks();
  rows = [
    row(1, 1, "web-old", before),
    row(2, 1, "web-old", before),
    row(3, 1, "web-active", before),
    row(4, 1, "web-active", after),
    row(5, 1, "app-thread", before),
    row(6, 1, null, before),
    row(7, 2, "web-old", before),
  ];
  table.groupBy.mockImplementation(async ({ where }) => {
    const groups = new Map();
    rows
      .filter((r) => r.workspaceId === where.workspaceId && r.api_session_id)
      .forEach((r) => {
        const g = groups.get(r.api_session_id) ?? { max: r.lastUpdatedAt, n: 0 };
        if (r.lastUpdatedAt > g.max) g.max = r.lastUpdatedAt;
        g.n++;
        groups.set(r.api_session_id, g);
      });
    return [...groups].map(([api_session_id, g]) => ({
      api_session_id,
      _max: { lastUpdatedAt: g.max },
      _count: { id: g.n },
    }));
  });
  table.count.mockImplementation(
    async ({ where }) => rows.filter(matches(where)).length
  );
  table.deleteMany.mockImplementation(async ({ where }) => {
    const total = rows.length;
    rows = rows.filter((r) => !matches(where)(r));
    return { count: total - rows.length };
  });
});

describe("WorkspaceChats.purgeApiSessions", () => {
  test("only counts by default", async () => {
    const count = await WorkspaceChats.purgeApiSessions({
      workspaceId: 1,
      sessionIds: ["web-old"],
    });
    expect(count).toBe(2);
    expect(table.deleteMany).not.toHaveBeenCalled();
  });

  test("deletes only the given sessions in the given workspace", async () => {
    const count = await WorkspaceChats.purgeApiSessions({
      workspaceId: 1,
      sessionIds: ["web-old"],
      dryRun: false,
    });
    expect(count).toBe(2);
    expect(ids()).toEqual([3, 4, 5, 6, 7]);
  });

  test("an empty or unknown session list deletes nothing", async () => {
    for (const sessionIds of [[], ["unknown"]]) {
      await WorkspaceChats.purgeApiSessions({
        workspaceId: 1,
        sessionIds,
        dryRun: false,
      });
    }
    expect(ids()).toHaveLength(7);
  });

  test("refuses a missing workspace id or session list", async () => {
    await expect(
      WorkspaceChats.purgeApiSessions({ sessionIds: ["web-old"], dryRun: false })
    ).rejects.toThrow("Invalid workspaceId");
    await expect(
      WorkspaceChats.purgeApiSessions({ workspaceId: 1, dryRun: false })
    ).rejects.toThrow("Invalid sessionIds");
    expect(ids()).toHaveLength(7);
  });

  test("throws on a database error so the caller can retry", async () => {
    table.deleteMany.mockRejectedValue(new Error("db down"));
    await expect(
      WorkspaceChats.purgeApiSessions({
        workspaceId: 1,
        sessionIds: ["web-old"],
        dryRun: false,
      })
    ).rejects.toThrow("db down");
  });
});

describe("WorkspaceChats.idleApiSessions", () => {
  test("lists only sessions with no recent activity and deletes nothing", async () => {
    const sessions = await WorkspaceChats.idleApiSessions(1, cutoff);
    expect(sessions).toEqual([
      { sessionId: "web-old", lastActivityAt: before, chatCount: 2 },
      { sessionId: "app-thread", lastActivityAt: before, chatCount: 1 },
    ]);
    expect(ids()).toHaveLength(7);
  });

  test("refuses a missing workspace id", async () => {
    await expect(
      WorkspaceChats.idleApiSessions(undefined, cutoff)
    ).rejects.toThrow("Invalid workspaceId");
  });
});
