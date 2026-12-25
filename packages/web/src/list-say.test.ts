import { describe, expect, it } from "vitest";
import type { Client, Connection, Project, TokenState } from "./api.js";
import { listSay } from "./list-say.js";
import type { State } from "./screen.js";

const conn = (id: string, tokenState: TokenState = "ok"): Connection => ({
  id,
  provider: "azure-devops",
  organization: `org-${id}`,
  tokenState,
});
const client = (id: string, ...connections: Connection[]): Client => ({
  id,
  name: `Client ${id}`,
  color: "#111111",
  connections,
});
const folder = (path: string) => ({ path, branch: null, lastTime: 0 });
const state = ({
  clients = [] as Client[],
  projects = [] as Project[],
  mascot = true,
  ...rest
}: Partial<State> & {
  clients?: Client[];
  projects?: Project[];
  mascot?: boolean;
} = {}): State => ({
  config: { mascot, clients, projects },
  sessions: [],
  folders: [],
  foldersError: "",
  online: true,
  picked: null,
  done: "",
  ...rest,
});

describe("listSay queue", () => {
  const s = {
    clients: [
      client("a", conn("ok")),
      client("b", conn("r", "refused"), conn("m", "missing")),
    ],
    folders: [folder("/w/csv")],
  };

  it("shows token problems first and counts them", () => {
    const say = listSay(state(s));
    expect(say.words).toContain("org-r");
    expect(say.count).toBe(2);
  });

  it("leaves ignored folders out", () => {
    const base = state();
    const say = listSay({
      ...base,
      config: { ...base.config, ignoredPaths: ["/o/dot"] },
      picked: "folder:/o/dot",
    });
    expect(say.words).not.toContain("dot");
    expect(say.actions.text).not.toContain("/o/dot");
  });

  it("skips an ignored folder that was read before it was ignored", () => {
    const base = state({ folders: [folder("/o/dot"), folder("/w/csv")] });
    const say = listSay({
      ...base,
      config: { ...base.config, ignoredPaths: ["/o/dot"] },
      picked: "folder:/o/dot",
    });
    expect(say.words).toContain("csv");
    expect(say.actions.text).not.toContain("/o/dot");
  });

  it("shows loose folders when no token is wrong", () => {
    const say = listSay(state({ folders: s.folders }));
    expect(say.words).toContain("csv");
    expect(say.count).toBe(0);
  });
});

describe("listSay Next", () => {
  const s = { folders: [folder("/w/a"), folder("/w/b"), folder("/w/c")] };

  it("walks the queue and wraps", () => {
    expect(listSay(state(s)).actions.text).toContain(
      'data-pick="folder:/w/b">Next 1 of 3</button>',
    );
    expect(
      listSay(state({ ...s, picked: "folder:/w/c" })).actions.text,
    ).toContain('data-pick="folder:/w/a">Next 3 of 3</button>');
  });

  it("has no number on a row outside the queue", () => {
    const say = listSay(
      state({ ...s, clients: [client("a")], picked: "client:a" }),
    );
    expect(say.actions.text).toContain('data-pick="folder:/w/a">Next</button>');
  });

  it("is absent when the only queue row shows", () => {
    const say = listSay(state({ folders: [folder("/w/a")] }));
    expect(say.actions.text).not.toContain("data-pick");
  });
});

describe("listSay rows", () => {
  it("asks for a new token when it is refused", () => {
    const say = listSay(
      state({ clients: [client("a", conn("x", "refused"))] }),
    );
    expect(say).toMatchObject({
      words:
        "Azure DevOps refused the token for Client a, so I get no pull request news from org-x.",
      pose: "tilt",
      color: "#111111",
    });
    expect(say.actions.text).toContain('href="#client=a:x">Paste a new token<');
  });

  it("asks for a token when it is missing", () => {
    const say = listSay(
      state({ clients: [client("a", conn("x", "missing"))] }),
    );
    expect(say.words).toBe(
      "I have no token for org-x, so I get no pull request news from there.",
    );
    expect(say.pose).toBe("tilt");
  });

  it("offers to set up a folder", () => {
    const say = listSay(
      state({ clients: [client("a")], folders: [folder("/w/my app")] }),
    );
    expect(say).toMatchObject({
      words: "my app has AI sessions but no project.",
      pose: "tilt",
      color: "",
    });
    expect(say.actions.text).toContain(
      'href="#project=%2Fw%2Fmy%20app">Set up project<',
    );
  });

  it("offers to ignore a folder with a plain button", () => {
    const say = listSay(state({ folders: [folder("/w/my app")] }));
    expect(say.actions.text).toContain(
      '<button type="button" class="button plain" data-act="ignore:/w/my app">Ignore<span class="sr"> /w/my app</span></button>',
    );
  });

  it("describes a client", () => {
    const project = { id: "p", clientId: "a", name: "Web" };
    const say = listSay(
      state({
        clients: [client("a", conn("x"))],
        projects: [project],
        picked: "client:a",
      }),
    );
    expect(say).toMatchObject({
      words: "Client a has 1 project. This is their color everywhere in Holk.",
      pose: "calm",
      color: "#111111",
    });
    expect(say.actions.text).toContain('href="#client=a">Edit client<');
  });

  const project = (extra: Partial<Project>) =>
    listSay(
      state({
        clients: [client("a")],
        projects: [{ id: "p", clientId: "a", name: "Web", ...extra }],
        picked: "project:p",
      }),
    );

  it("describes a project with pull request news", () => {
    const paths = [{ path: "/w/a", connectionId: "x" }];
    expect(project({ paths })).toMatchObject({
      words: "Web has 1 folder. I check its pull requests every 2 minutes.",
      pose: "calm",
      color: "#111111",
    });
    expect(project({ paths, pollSeconds: 60, color: "#222222" })).toMatchObject(
      {
        words: "Web has 1 folder. I check its pull requests every 1 minute.",
        color: "#222222",
      },
    );
  });

  it("describes a project without pull request news", () => {
    const paths = [{ path: "/w/a" }, { path: "/w/b" }];
    expect(project({ paths }).words).toBe(
      "Web has 2 folders. I count your AI use there.",
    );
  });

  it("offers to edit the picked project", () => {
    expect(project({}).actions.text).toContain(
      'href="#edit=p">Edit project</a>',
    );
  });

  it("describes a project without folders", () => {
    expect(project({}).words).toBe(
      "Web has no folders, so there is nothing to count. Add one, or delete the project.",
    );
  });
});

describe("listSay done", () => {
  it("takes priority, in the color of the picked row", () => {
    const say = listSay(
      state({
        clients: [client("a", conn("x", "refused"))],
        picked: "client:a",
        done: "Saved. Client a is up to date.",
      }),
    );
    expect(say).toMatchObject({
      words: "Saved. Client a is up to date.",
      pose: "happy",
      color: "#111111",
      count: 1,
    });
    expect(say.actions.text).toBe("");
  });
});

describe("listSay after an ignore change", () => {
  const said = (doneKind: "ignored" | "stopped", ...paths: string[]) =>
    listSay(state({ folders: paths.map(folder), done: "Done. x", doneKind }));

  it("stays calm and offers Next after Ignore", () => {
    const say = said("ignored", "/w/b");
    expect(say).toMatchObject({ words: "Done. x", pose: "calm", color: "" });
    expect(say.actions.text).toBe(
      '<button type="button" class="button plain" data-pick="folder:/w/b">Next</button>',
    );
  });

  it("has no Next when the queue is empty", () => {
    expect(said("ignored").actions.text).toBe("");
  });

  it("stays calm with no action after Stop ignoring", () => {
    const say = said("stopped", "/w/b");
    expect(say).toMatchObject({ words: "Done. x", pose: "calm" });
    expect(say.actions.text).toBe("");
  });
});

describe("listSay empty queue", () => {
  it("says everything is set up", () => {
    const say = listSay(
      state({
        clients: [client("a")],
        projects: [{ id: "p", clientId: "a", name: "Web" }],
      }),
    );
    expect(say).toMatchObject({
      words: "Everything is set up: 1 project for 1 client.",
      pose: "asleep",
      color: "",
    });
    expect(say.actions.text).toBe("");
  });
});

describe("listSay without clients", () => {
  it("greets and offers the first project", () => {
    const say = listSay(state());
    expect(say.words).toBe(
      "Hi, I'm Pellet. Pick a folder, and I'll read the project from its git remote.",
    );
    expect(say.actions.text).toContain('href="#add">Add your first project<');
  });

  it("greets before the first folder", () => {
    const say = listSay(state({ folders: [folder("/w/a")] }));
    expect(say.words).toBe("Hi, I'm Pellet. a has AI sessions but no project.");
    expect(say.actions.text).not.toContain("#add");
  });

  it("drops the name with the mascot off", () => {
    expect(listSay(state({ mascot: false })).words).toBe(
      "Pick a folder, and I'll read the project from its git remote.",
    );
    expect(
      listSay(state({ mascot: false, folders: [folder("/w/a")] })).words,
    ).toBe("a has AI sessions but no project.");
  });
});

describe("listSay fallbacks", () => {
  it("never says all is set up when the folders failed", () => {
    const say = listSay(
      state({ clients: [client("a")], foldersError: "Sessions failed" }),
    );
    expect(say).toMatchObject({ words: "Sessions failed", pose: "calm" });
  });

  it.each(["client:gone", "project:gone", "folder:/gone", "nonsense"])(
    "falls back to the queue when %s is gone",
    (picked) => {
      const say = listSay(state({ folders: [folder("/w/a")], picked }));
      expect(say.words).toContain("a has AI sessions");
    },
  );
});
