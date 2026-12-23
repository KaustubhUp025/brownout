// Tells "gh is missing", "gh is not signed in" and "GitHub could not be reached" apart. Never returns a token.
import type { GitHubClient } from "./gh.js";

export type SignInState = "ok" | "gh-missing" | "signed-out" | "unreachable";

export interface SignInResult {
  state: SignInState;
  /** The login on success, otherwise a short sentence naming what is wrong and the one command that repairs it. */
  message: string;
}

const MISSING = /ENOENT|is not recognized|command not found/i;
const SIGNED_OUT = /gh auth login|GH_TOKEN|GITHUB_TOKEN|HTTP 401|Bad credentials|not logged in/i;

function textOf(err: unknown): string {
  const { stderr, message } = (err ?? {}) as { stderr?: unknown; message?: unknown };
  const text = `${typeof message === "string" ? message : String(err)}\n${typeof stderr === "string" ? stderr : ""}`;
  return text.replace(/\s+/g, " ").trim();
}

/**
 * Asks GitHub who the viewer is. The client already waits out a lost connection and retries server errors,
 * so an error that is left is either a missing or signed-out gh or a real network error, which is reported as it is.
 */
export async function checkSignedIn(gh: GitHubClient): Promise<SignInResult> {
  try {
    return { state: "ok", message: await gh.getViewerLogin() };
  } catch (err: unknown) {
    const text = textOf(err);
    if (MISSING.test(text)) {
      return { state: "gh-missing", message: "gh was not found. Install the GitHub CLI: https://cli.github.com" };
    }
    if (SIGNED_OUT.test(text)) return { state: "signed-out", message: "gh is not signed in. Run: gh auth login" };
    return { state: "unreachable", message: `Could not reach GitHub: ${text.slice(0, 300)}` };
  }
}

/** Throws the message of `checkSignedIn` unless gh is signed in. */
export async function requireSignedIn(gh: GitHubClient): Promise<void> {
  const result = await checkSignedIn(gh);
  if (result.state !== "ok") throw new Error(result.message);
}
