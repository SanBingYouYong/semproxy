// Sessions are named by when they were launched until someone renames one.

const ID_SHAPE = /^(\d{4})-(\d{2})-(\d{2})T(\d{2})-(\d{2})-(\d{2})-(\d{3})Z$/;

/** The instant a timestamp id encodes, or null for anything else. */
export function idTime(id: string) {
  const match = id.match(ID_SHAPE);
  if (!match) return null;
  const [, y, mo, d, h, mi, s, ms] = match;
  return new Date(Date.UTC(+y, +mo - 1, +d, +h, +mi, +s, +ms));
}

/** "Sep 22 15:12" in local time — the id itself is UTC and unreadable at a glance. */
export function timestampTitle(id: string) {
  const time = idTime(id);
  return time ? clockTitle(time) : id;
}

/** The same title for any instant, e.g. the one a template saved now would get. */
export function clockTitle(time: Date) {
  const date = time.toLocaleDateString("en-US", { month: "short", day: "numeric" });
  const clock = time.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit", hour12: false });
  return `${date} ${clock}`;
}

export function sessionTitle(session: { id: string; title: string | null }) {
  return session.title?.trim() || timestampTitle(session.id);
}
