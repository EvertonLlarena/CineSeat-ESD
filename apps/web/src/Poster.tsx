/**
 * The catalog has no images, so each movie gets a generated poster: a gradient picked
 * from its id, so it is always the same, with the title set in large type.
 */
const PALETTES = [
  ['#3b1f4a', '#c2410c'],
  ['#0f2a43', '#0e7490'],
  ['#3f1d1d', '#b91c1c'],
  ['#1e293b', '#7c3aed'],
  ['#1f2d1f', '#4d7c0f'],
  ['#2b1d0e', '#d97706'],
] as const;

function hash(text: string): number {
  let h = 0;
  for (const char of text) h = (h * 31 + char.charCodeAt(0)) >>> 0;
  return h;
}

interface Props {
  movie: { id: string; title: string; rating?: string };
  size?: 'sm' | 'md' | 'lg';
}

export function Poster({ movie, size = 'md' }: Props) {
  const [from, to] = PALETTES[hash(movie.id) % PALETTES.length]!;
  const angle = 140 + (hash(movie.title) % 60);
  return (
    <div
      className={`poster poster-${size}`}
      style={{ background: `radial-gradient(circle at 70% 20%, ${to}cc, transparent 55%), linear-gradient(${angle}deg, ${from}, ${to})` }}
      aria-hidden="true"
    >
      <span className="poster-title">{movie.title}</span>
      {movie.rating && size !== 'sm' && <Rating value={movie.rating} />}
    </div>
  );
}

/** Brazilian age rating, in the colors of the official classification. */
export function Rating({ value }: { value: string }) {
  const label = value === 'L' ? 'Livre para todos os públicos' : `Não recomendado para menores de ${value} anos`;
  return (
    <span className={`rating rating-${value}`} title={label} aria-label={label}>
      {value}
    </span>
  );
}
