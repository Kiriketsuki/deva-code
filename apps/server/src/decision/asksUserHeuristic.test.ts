import { describe, expect, it } from "vite-plus/test";

import { ASKS_USER_PATTERNS, asksUser, type AsksUserTrigger } from "./asksUserHeuristic.ts";

interface Sample {
  readonly text: string;
  readonly asks: boolean;
  readonly trigger?: AsksUserTrigger;
}

/**
 * Final replies of Owner and Orch turns, written in the forms those threads use. `asks` is the
 * label a person gives: does the reply ask the user to decide, confirm, approve or act?
 */
const SAMPLES: ReadonlyArray<Sample> = [
  // Asks the user.
  { text: "PR #57 is green and the review gave GO. Should I merge it into main?", asks: true },
  { text: "Both options work. Which one do you want: the queue or the cron job?", asks: true },
  { text: "Do you want me to open the follow-up issue now?", asks: true },
  { text: "The migration is ready. Want me to run it against staging?", asks: true },
  { text: "Main merges need your approval under the Human only policy.", asks: true },
  { text: "Please approve the merge of PR #57 when you have a moment.", asks: true },
  { text: "Let me know which provider you prefer for the review lane.", asks: true },
  { text: "I need your decision on the API shape before I start the build.", asks: true },
  { text: "Waiting on your go-ahead to start PR B.", asks: true },
  {
    text: "CHANGED: merged #55.\nWAITING ON: CI for #57.\nNEEDS YOU: approve the main merge of #57.",
    asks: true,
  },
  { text: "**NEEDS YOU:** pick a name for the new package.", asks: true },
  { text: "Is it OK to drop the legacy table now?", asks: true },
  { text: "Shall I start the release build?", asks: true },
  { text: "Can you confirm the staging URL is still correct?", asks: true },
  { text: "Would you like the report as a PR comment or as an issue?", asks: true },
  { text: "Your call: keep the flag on by default, or ship it off?", asks: true },
  { text: "Reply with the branch name you want for the hotfix.", asks: true },
  { text: "To finish, you need to sign in to the registry with `npm login`.", asks: true },
  { text: "Over to you for the final approval.", asks: true },
  { text: "Tell me whether to keep the old endpoint alive for a week.", asks: true },
  {
    text: "The build child reported GO at 3f9c2ab. Should I merge it?",
    asks: true,
    trigger: "agent",
  },
  {
    text: "Review is GO. Main merges need your approval, so I hold the merge.",
    asks: true,
    trigger: "agent",
  },
  { text: "Ready for me to cut the release?", asks: true },
  { text: "Any objection to closing #40 as a duplicate?", asks: true },
  // Shapes from real Owner replies, reworded.
  { text: "Good to merge PR #18 now and move on to review 6?", asks: true },
  { text: "PR #108 is unchanged and still waits for your merge.", asks: true, trigger: "agent" },
  { text: "You can merge four PRs now, in this order:", asks: true, trigger: "agent" },
  { text: "Standing by on your go for merging PR #83.", asks: true },
  { text: "Let me know if you want the direct APK link.", asks: true },
  { text: "The install job retries until you approve the prompt on the phone.", asks: true },
  // A card in the subject is not a Needs You card.
  { text: "Should I merge the card layout fix?", asks: true },
  // Asks nothing of the user.
  { text: "Merged PR #57 at 3f9c2ab. CI is green on main.", asks: false },
  { text: "The build child is still running. I check its CI when it reports.", asks: false },
  { text: "I created a Needs You card for the merge approval.", asks: false },
  { text: "Opened the Needs You card with deva_needs_you. I keep working on #58.", asks: false },
  {
    text: "Why did the test fail? The cache key changed between runs, so I fixed it.",
    asks: false,
  },
  { text: "If you want a different layout later, I can change it.", asks: false },
  { text: "Done. Let me know if you have any questions.", asks: false },
  { text: 'The user asked: "should I merge it?" I answered with the merge policy.', asks: false },
  {
    text: "```ts\nconst ok = confirm('Should I proceed?');\n```\nAdded the confirm dialog.",
    asks: false,
  },
  {
    text: "> Do you want me to merge?\nThe child asked this. I told it to wait for CI.",
    asks: false,
  },
  { text: "Summary: 3 PRs merged, 1 open. Nothing needs you right now.", asks: false },
  { text: "NEEDS YOU: none.", asks: false },
  { text: "The review asked whether we should keep the flag. I kept it, as logged.", asks: false },
  {
    text: "Told the build child to rebase on main and push again.",
    asks: false,
    trigger: "agent",
  },
  {
    text: "Can you rerun the flaky test and report back? Sent to the child too.",
    asks: false,
    trigger: "agent",
  },
  {
    text: "Wait resolved: CI is green at 841e408. Moving on to the review.",
    asks: false,
    trigger: "system",
  },
  { text: "The answer to your question is yes: the cache lives for 15 seconds.", asks: false },
  {
    text: "Should the server cache this? No: the read is cheap, so I removed the cache.",
    asks: false,
  },
  { text: "You asked for a short update: #57 merged, #58 in review.", asks: false },
  { text: "I picked option B, because it keeps the role on the server.", asks: false },
  { text: "Next: I start PR B from the new main.", asks: false },
  { text: "Build is green.\nNEEDS YOU: nothing new.", asks: false, trigger: "agent" },
  { text: "I'll ping you when something needs your decision.", asks: false },
  { text: "Owner: Mobile has a new question waiting for your reply there.", asks: false },
  { text: "It shows an error for a reply with no report.", asks: false, trigger: "agent" },
  {
    text: "The morning card names it, and I hold each release until you answer that card.",
    asks: false,
    trigger: "agent",
  },
  { text: "I will send you both links, so you can merge them after #108.", asks: false },
  { text: "This reverses my decision to wait for your word.", asks: false, trigger: "agent" },
  {
    text: "The platform team must decide whether this fix or a follow-up changes it.",
    asks: false,
  },
  { text: "", asks: false },
  // Review findings: footers that name nothing, negated needs, agent-directed requests, quotes.
  { text: "**NEEDS YOU:** nothing new.", asks: false },
  { text: "CI no longer needs your approval.", asks: false },
  { text: "Can you please run the test?", asks: false, trigger: "agent" },
  { text: "~~~\nShould I proceed?\n~~~\nAdded the prompt to the setup script.", asks: false },
  { text: "The dialog reads 'Should I proceed?' and has two buttons.", asks: false },
  // Second review: a placeholder footer, a negated wait, a request to a named agent.
  { text: "NEEDS YOU: ...", asks: false },
  { text: "The deploy is no longer waiting on your decision.", asks: false },
  { text: "Build, please confirm the test results.", asks: false, trigger: "agent" },
];

describe("asksUser", () => {
  it("classifies the labeled replies with no false positive", () => {
    const outcomes = SAMPLES.map((sample) => ({
      sample,
      predicted: asksUser(sample.text, sample.trigger ?? "human").asks,
    }));
    const falsePositives = outcomes.filter(({ sample, predicted }) => predicted && !sample.asks);
    const falseNegatives = outcomes.filter(({ sample, predicted }) => !predicted && sample.asks);
    expect(falsePositives.map(({ sample }) => sample.text)).toEqual([]);
    expect(falseNegatives.map(({ sample }) => sample.text)).toEqual([]);
    expect(SAMPLES.filter((sample) => sample.asks)).toHaveLength(31);
    expect(SAMPLES.filter((sample) => !sample.asks)).toHaveLength(38);
  });

  it("names the signal that matched", () => {
    expect(asksUser("Should I merge it?", "human")).toEqual({
      asks: true,
      signal: "permission question",
    });
    expect(asksUser("Merged.", "human")).toEqual({ asks: false, signal: null });
  });

  it("runs each pattern in linear time on a 50 KB adversarial reply", () => {
    const size = 50_000;
    const fill = (unit: string) => unit.repeat(Math.ceil(size / unit.length)).slice(0, size);
    const replies = [
      fill("\n"),
      fill("\n \t\n"),
      `NEEDS YOU:${fill(" ")}x`,
      fill("\nNEEDS YOU: * _ \n"),
      fill("**NEEDS YOU:**    \n\n"),
      fill("“"),
      fill("‘"),
      fill('"'),
      fill(" 'a"),
      fill("`"),
      fill("```"),
      fill("~~~ "),
      fill(" \n>"),
      fill("should you "),
      fill("please "),
      fill("no longer "),
      fill("a"),
    ];
    // The best of three runs keeps runner load out of the reading.
    const fastestMs = (run: () => void): number => {
      let fastest = Number.POSITIVE_INFINITY;
      for (let attempt = 0; attempt < 3; attempt += 1) {
        // oxlint-disable-next-line deva/no-wall-clock-in-tests -- the budget guards the event loop against a backtracking pattern, and only elapsed time shows it
        const started = performance.now();
        run();
        // oxlint-disable-next-line deva/no-wall-clock-in-tests -- see above
        fastest = Math.min(fastest, performance.now() - started);
      }
      return fastest;
    };
    for (const reply of replies) {
      for (const pattern of ASKS_USER_PATTERNS) {
        const fresh = new RegExp(pattern.source, pattern.flags);
        const elapsed = fastestMs(() => reply.replace(fresh, " "));
        expect({ pattern: pattern.source.slice(0, 40), under10Ms: elapsed < 10 }).toEqual({
          pattern: pattern.source.slice(0, 40),
          under10Ms: true,
        });
      }
      expect(fastestMs(() => asksUser(reply, "human"))).toBeLessThan(50);
    }
  });
});
