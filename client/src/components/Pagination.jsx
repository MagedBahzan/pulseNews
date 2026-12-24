export default function Pagination({ page, pages, onChange }) {
  if (!pages || pages <= 1) return null;
  const numbers = Array.from({ length: pages }, (_, i) => i + 1);

  return (
    <nav className="pagination" aria-label="Pagination">
      <button
        type="button"
        className="page-btn"
        disabled={page <= 1}
        onClick={() => onChange(page - 1)}
      >
        &larr; Prev
      </button>
      {numbers.map((n) => (
        <button
          key={n}
          type="button"
          className={`page-btn${n === page ? ' active' : ''}`}
          aria-current={n === page ? 'page' : undefined}
          onClick={() => onChange(n)}
        >
          {n}
        </button>
      ))}
      <button
        type="button"
        className="page-btn"
        disabled={page >= pages}
        onClick={() => onChange(page + 1)}
      >
        Next &rarr;
      </button>
    </nav>
  );
}
