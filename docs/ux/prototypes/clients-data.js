// Fake data for clients.html, on top of data.js.
const setClient = (id, ticketRegex, ...connections) =>
  Object.assign(
    clients.find((c) => c.id === id),
    {
      ticketRegex,
      connections: connections.map(([organization, token]) => ({
        id: organization,
        organization,
        token,
      })),
    },
  );
setClient("fjord", "NET-\\d+", ["vintervolt", "saved"]);
setClient("havn", "HAV-\\d+", ["havneby", "saved"], ["port-shared", "saved"]);
setClient("korn", "KH-\\d+", ["kornhuset", "refused"]);
setClient("lyng", "LH-\\d+", ["lyngby-health", "saved"]);

const setProject = (id, connectionId, ...repos) =>
  Object.assign(
    projects.find((p) => p.id === id),
    {
      color: "",
      ticketRegex: "",
      pollMinutes: 2,
      paths: repos.map((repo) => ({
        path: `~/work/${repo}`,
        repo,
        connectionId,
      })),
    },
  );
setProject("meter", "vintervolt", "meter-portal", "meter-api");
setProject("outage", "vintervolt", "outage-map");
setProject("berth", "havneby", "berth-planner");
setProject("customs", "port-shared", "customs-api").color = "#1F7168";
setProject("shop", "kornhuset", "kornhuset-shop");
setProject("journal", "lyngby-health", "journal-sync").pollMinutes = 10;

// Folders with AI sessions that no project holds, and what git says about them.
const folders = [
  { path: "~/sandbox/csv-cleanup", last: "19 min ago", branch: "main" },
  {
    path: "~/work/tide-service",
    last: "3 days ago",
    branch: "feature/HAV-230-tide-feed",
    organization: "havneby",
  },
  {
    path: "~/work/nordlys-app",
    last: "6 days ago",
    branch: "feature/NOR-12-login",
    organization: "nordlys",
  },
  {
    path: "~/oss/csv-tools",
    last: "2 weeks ago",
    branch: "fix/quotes",
    other: "GitHub",
  },
];
