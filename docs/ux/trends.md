# Trends

## Status

accepted

## Goal

"Is my AI use going up or down, and where is it going?"

A third page, "Trends", between "Dashboard" and "Clients & projects" in the header.

The [SPEC](../SPEC.md) asks for this page (Goals). The data needs no new API field.

## Data

A bucket is one local day (30 days) or one local week from Monday (12 weeks).

| Item                                                     | Source                                                                                  |
| -------------------------------------------------------- | --------------------------------------------------------------------------------------- |
| Cost, tokens, unpriced models per client per bucket      | [SPEC 5, Web API](../SPEC.md#web-api), `/api/usage?groupBy=client`, one request a bucket |
| Active time per client per bucket                        | The same requests, `activeMs` ([SPEC 7](../SPEC.md#7-ai-usage-tracking))                |
| Cost, tokens, active time per project, this period       | Web API, `/api/usage?groupBy=project` over the period                                   |
| The same for the period before                           | The same, over the earlier period                                                       |
| Client totals of active time, both periods               | `/api/usage?groupBy=client` over each period                                            |
| Client and project names and colors                      | [SPEC 10](../SPEC.md#10-configuration), `GET /api/config`                               |

Rules:

- A period longer than 32 days is read in adjacent ranges and added
  ([Web API](../SPEC.md#web-api)). Requests run one at a time.
- Active time may be added across buckets for one client or project. It is never added
  across clients or projects, because time overlaps. So there is no total active time
  (see Decisions).
- The earlier period ends at the same point as this one: on day 30, part way through,
  the earlier day 30 is cut at the same clock time.

## Layout

```
h(o)lk   Dashboard   [Trends]   Clients & projects

Trends                                        ( 30 days ) ( 12 weeks )

$412 estimated        +$96 compared with the 30 days before ($316)
486M tokens           +112M

Per day                                            ( Cost ) ( Tokens )
$40 |                            #
    |            #       =       #  #     =
$20 |      #  =  #    #  #       #  #  #  #
    |   =  #  #  #    #  =  _    =  #  =  #  _
  0 +------------------------------------------------
     26 Nov          3 Dec            17 Dec     Today

Thu 18 Dec   $38.20   Vintervolt $24.10, Havneby $11.00, Unassigned $3.10

Active time per client
                                                     30 days     before
[] Vintervolt Nett   _.:|.__.:||._.:|:.__.:|||.        41 h       33 h
[] Havneby Port      ||:.__::._.:..__.:._..::.         22 h       29 h
[] Unassigned        .___._____..___.___._.___          3 h        1 h

Projects, biggest change first
Project           Client           Cost    Change    Active   Change
Meter portal      Vintervolt Nett  $210     +$120     28 h     +11 h
Berth planner     Havneby Port      $61      -$40     14 h      -6 h
Web shop          Kornhuset         $48      +$16      9 h      +2 h

> Show the numbers per day
```

The content is one column, at most about 920 px wide. The three blocks share one time
axis and one range choice. In a narrow window (860 px and down) the figures stack, the
client totals move under the name, and the project table drops to two lines a row. The
30 columns shrink to fit; there is no sideways scroll.

### Blocks

| Block                  | Question                               | Drawn as                                                          |
| ---------------------- | -------------------------------------- | ----------------------------------------------------------------- |
| Two figures            | Up or down?                            | Text                                                              |
| Per day (or per week)  | When, how much, and for whom?          | Columns, stacked by client, client colors                         |
| Active time per client | Whose work is taking more of my time?  | One small column row per client, one shared scale, client color   |
| Projects               | What caused the change?                | Table, sorted by the size of the cost change (tokens if no price) |

Columns are plain `div` or SVG rectangles. No chart library.

### Layout choices

- Name "Trends": it says what the page is for; "History" already means the event timeline.
- 30 days and 12 weeks only: both show a direction, and each stays a small read.
- Columns, not lines: a day without work is a gap, not a slope to zero.
- One stacked chart for cost: cost and tokens may be added, so total and split fit in one.
- Separate rows for active time: stacking would add overlapping time.
- A table for projects: there can be many, and colors repeat within a client.
- No owl and no nesting box column: nothing needs the user here, and charts need width.

## States

| State                          | What shows                                                                                          |
| ------------------------------ | --------------------------------------------------------------------------------------------------- |
| Loading                        | Title and range buttons. "Reading {n} of {m} days..." in place of the blocks. No half-drawn chart.  |
| No usage in either period      | "No usage in this period." The range buttons stay.                                                  |
| No earlier usage               | No change figures. "No earlier data to compare with." The "before" and "Change" columns are hidden. |
| No price for any model         | "Tokens" is chosen. "Cost" shows the no-price text. Cost figures and columns say "no price".        |
| Some models have no price      | Costs get "+", with a note that lists the models, as on the dashboard.                              |
| Day or week with no usage      | No column, but its radio stays. The readout says "No usage".                                                             |
| Current day or week            | The last column, labelled "Today" or "This week". The readout adds "so far".                        |
| Unassigned                     | A client like the others, last, in `wood`. In the table, project "Unassigned" with client "-".      |
| No projects yet                | All usage is "Unassigned". A line links to "Clients & projects".                                    |
| A request fails                | "Could not load trends: {error}" and "Try again". No partial chart: a gap would look like no work.  |
| Daemon unreachable             | Banner as on the dashboard. Data already shown stays.                                               |

The page reads on open, on a range change and when the tab is shown again. It does not
poll every 2 seconds: past days do not change while the user looks.

## Interactions

- **Range:** "30 days" or "12 weeks". The browser remembers it.
- **Cost / Tokens:** switches the stacked chart only. No new read.
- **Pick a day or week:** click a column, or move with the arrow keys. The columns are
  one native radio group, so it is one tab stop with no custom shortcuts. The readout
  below the chart names each client, with their cost or tokens and
  their active time. With "Tokens" it also gives in, out, cache write and
  cache read for the bucket. The same bucket is marked in the client rows. Today is
  picked on open.
- **Picked column:** a 2 px `ink` outline and an `ink` mark under the axis. The same mark
  shows under that bucket in the client rows. Keyboard focus adds the 3 px `ink` focus ring.
- **Show the numbers per day (or week):** a disclosure with a table: bucket, then cost,
  tokens and active time for each client.

## Copy

| Where                | Text                                                                                     |
| -------------------- | ---------------------------------------------------------------------------------------- |
| Page title, nav      | "Trends"                                                                                 |
| Range                | "30 days", "12 weeks"                                                                    |
| Block titles         | "Per day" / "Per week", "Active time per client", "Projects, biggest change first"       |
| Measure              | "Cost", "Tokens"                                                                         |
| Figures              | "{cost} estimated", "{n} tokens", "{change} compared with the {range} before ({before})" |
| Table headings       | "Project", "Client", "Cost", "Change", "Active", "before"                                |
| Disclosure           | "Show the numbers per day" / "Show the numbers per week"                                 |
| Empty                | "No usage in this period."                                                               |
| No earlier data      | "No earlier data to compare with."                                                       |
| No price             | "No model has a price. Add prices in config.json to see cost."                           |
| Loading              | "Reading {n} of {m} days..." / "... weeks..."                                            |
| Failed               | "Could not load trends: {error}", "Try again"                                            |

## Accessibility

- A change has a sign ("+", "-"), never only a color or an arrow. No up or down colors.
- Stacked segments have a 2 px gap in `page` color and the same order in every column.
  Color is not the only carrier: the readout and the numbers table name each client.
- Some client colors and `wood` are below 3:1 against `page`. The
  [design system](design-system.md#rules) exception for chart columns needs text beside
  them: the readout names each client with cost or tokens and active time.
- Each column's radio has a name such as "Thu 18 December, $38.20 estimated".
- The readout is a polite live region. Axis labels are real text.
- Focus order: header, range, measure, columns, client rows, project table, disclosure.
- No animation. Mode follows the OS.

## Decisions

- The name is "Trends". The ranges are 30 days and 12 weeks.
- Unassigned columns are filled with `wood`. The page has no owl.
- The readout is the text beside low-contrast columns.
- There is no total active time.

## Known limits

- The design assumes about 30 requests for one open of the page is fast enough
  (unverified, see [SPEC 14](../SPEC.md#14-facts)).
- History starts with the logs on disk. Claude Code may delete old logs (unverified), so
  a new install may have about one month. The comparison is then too low for the earlier
  period, and the API does not say when data starts.
