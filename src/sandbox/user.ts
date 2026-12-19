export interface SandboxUser {
  uid: number;
  gid: number;
}

export const NOBODY_USER: SandboxUser = { uid: 65534, gid: 65534 };

/**
 * The user the sandbox runs as on a mounted work folder: the host user, or
 * nobody when the host is root or has no uid. The image build and `--user`
 * must both take it from here.
 */
export function sandboxUser(): SandboxUser {
  if (typeof process.getuid === "function" && typeof process.getgid === "function") {
    const uid = process.getuid();
    if (uid !== 0) {
      return { uid, gid: process.getgid() };
    }
  }
  return NOBODY_USER;
}
