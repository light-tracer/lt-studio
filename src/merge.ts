import { diffArrays } from 'diff';

export type Choice = 'mine' | 'server' | 'both';
export type Clash = { mine: string; server: string; line: number };
type Edit = { start: number; end: number; lines: string[] };

const split = (text: string) => text.match(/[^\n]*\n|[^\n]+$/g) || [];
function edits(base: string[], next: string[]) {
  const result: Edit[] = [];
  let at = 0;
  let open: Edit | undefined;
  for (const { added, removed, value } of diffArrays(base, next)) {
    if (!added && !removed) {
      at += value.length;
      open = undefined;
      continue;
    }
    if (!open) result.push((open = { start: at, end: at, lines: [] }));
    if (removed) open.end = at += value.length;
    else open.lines.push(...value);
  }
  return result;
}

// Three-way line merge. Edits that touch each other need a decision, as in Git.
export function mergeText(base: string, mine: string, server: string): (string | Clash)[] {
  const source = split(base);
  const sides = [edits(source, split(mine)), edits(source, split(server))];
  const parts: (string | Clash)[] = [];
  const push = (text: string) => {
    if (!text) return;
    if (typeof parts.at(-1) === 'string') parts[parts.length - 1] += text;
    else parts.push(text);
  };
  let at = 0;
  while (sides[0].length || sides[1].length) {
    const start = Math.min(...sides.map((side) => side[0]?.start ?? Infinity));
    let end = start;
    const taken: Edit[][] = [[], []];
    for (let grew = true; grew;) {
      grew = false;
      for (const i of [0, 1])
        while (sides[i].length && sides[i][0].start <= end) {
          const edit = sides[i].shift()!;
          taken[i].push(edit);
          end = Math.max(end, edit.end);
          grew = true;
        }
    }
    push(source.slice(at, start).join(''));
    const [a, b] = taken.map((side) => {
      let text = '';
      let from = start;
      for (const edit of side) {
        text += source.slice(from, edit.start).join('') + edit.lines.join('');
        from = edit.end;
      }
      return text + source.slice(from, end).join('');
    });
    if (!taken[1].length || a === b) push(a);
    else if (!taken[0].length) push(b);
    else parts.push({ mine: a, server: b, line: start + 1 });
    at = end;
  }
  push(source.slice(at).join(''));
  return parts;
}

export function mergeValue(base: string, mine: string, server: string): string | Clash {
  if (mine === server || server === base) return mine;
  return mine === base ? server : { mine, server, line: 0 };
}

export function decide(clash: Clash, choice: Choice) {
  if (choice !== 'both') return clash[choice];
  const gap = clash.mine && clash.server && !clash.mine.endsWith('\n') ? '\n' : '';
  return clash.mine + gap + clash.server;
}
