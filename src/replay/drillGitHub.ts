// The two GitHub writes that `brownout drill` needs and the client lacks: closing a pull request and deleting a branch.
// Each is checked against what this run made, so that the drill can never touch a real pull request or branch.
// It goes through the same `gh` helper as the rest of the client. It sets no label and arms nothing.
import { assertRepoAllowed } from "../config.js";
import { isNotFound, type GitHubClient, type PullRequest } from "../github/gh.js";
import { READY_PREFIX } from "../github/ready.js";

export const DRILL_TITLE_PREFIX = "[DRILL]";
/** The title that the verifier gives a lane pull request of a commit. */
const laneTitle = (sha7: string) => new RegExp(`^\\[brownout\\] verify \\S+ @ ${sha7}$`);

const encodeBranch = (name: string) => name.split("/").map(encodeURIComponent).join("/");

export class DrillGitHub {
  private readonly gh: GitHubClient;
  private readonly repo: string;
  private readonly branches = new Set<string>();
  private readonly drillPrs = new Set<number>();
  /** Verify lane branch -> the first seven characters of the drill commit it was made for. */
  private readonly laneBranches = new Map<string, string>();

  constructor(gh: GitHubClient, repo: string) {
    assertRepoAllowed(repo);
    this.gh = gh;
    this.repo = repo;
  }

  /** A branch of a drill commit that this run made, or found with the content it would have made. */
  ownBranch(name: string): void {
    this.branches.add(name);
  }

  /** A `[DRILL]` pull request of this run. */
  ownPullRequest(number: number): void {
    this.drillPrs.add(number);
  }

  /** The branch of a verify lane of a drill commit of this run. */
  ownLane(branch: string, sha7: string): void {
    this.branches.add(branch);
    this.laneBranches.set(branch, sha7);
  }

  private refuseUnlessOwn(pr: PullRequest): void {
    const title = pr.title ?? "";
    const head = pr.head.ref ?? "";
    const where = `${this.repo}#${pr.number}`;
    if (pr.head.repo !== undefined && pr.head.repo !== this.repo) {
      throw new Error(`Refusing to close ${where}: its branch comes from ${pr.head.repo}.`);
    }
    const lane = this.laneBranches.get(head);
    if (lane !== undefined && laneTitle(lane).test(title)) return;
    if (!title.startsWith(DRILL_TITLE_PREFIX)) {
      throw new Error(`Refusing to close ${where}: the title does not start with ${DRILL_TITLE_PREFIX} and it is no verify lane of a drill commit.`);
    }
    if (!this.drillPrs.has(pr.number)) throw new Error(`Refusing to close ${where}: this run did not open it.`);
  }

  /** Closes one pull request of this run. False when it was closed already. */
  async closePullRequest(number: number): Promise<boolean> {
    assertRepoAllowed(this.repo);
    const pr = await this.gh.getPullRequest(this.repo, number);
    this.refuseUnlessOwn(pr);
    if (pr.state !== "open") return false;
    await this.gh.api(`repos/${this.repo}/pulls/${number}`, undefined, { state: "closed" }, "PATCH");
    return true;
  }

  /** Deletes one branch of this run. False when it is gone already. */
  async deleteBranch(name: string): Promise<boolean> {
    assertRepoAllowed(this.repo);
    if (!this.branches.has(name)) throw new Error(`Refusing to delete branch '${name}' in ${this.repo}: this run did not create it.`);
    if (name.startsWith(READY_PREFIX)) throw new Error(`Refusing to delete '${name}': it is a ready branch.`);
    try {
      await this.gh.api(`repos/${this.repo}/git/refs/heads/${encodeBranch(name)}`, undefined, undefined, "DELETE");
      return true;
    } catch (err: unknown) {
      if (isNotFound(err) || /Reference does not exist/i.test(String(err))) return false;
      throw err;
    }
  }
}
