import ArticleCard, { CardSkeleton } from './ArticleCard.jsx';
import Pagination from './Pagination.jsx';

export default function ArticleGrid({
  articles,
  loading,
  error,
  page,
  pages,
  onPageChange,
  onRetry,
  emptyTitle = 'No articles found',
  emptyText = 'Try a different search term or browse another section.',
}) {
  if (loading) {
    return (
      <div className="card-grid">
        {Array.from({ length: 6 }).map((_, i) => (
          <CardSkeleton key={i} />
        ))}
      </div>
    );
  }

  if (error) {
    return (
      <div className="state-box">
        <h3>Something went wrong</h3>
        <p>{error}</p>
        {onRetry && (
          <button type="button" className="btn btn-accent" onClick={onRetry}>
            Try again
          </button>
        )}
      </div>
    );
  }

  if (!articles.length) {
    return (
      <div className="state-box">
        <h3>{emptyTitle}</h3>
        <p>{emptyText}</p>
      </div>
    );
  }

  return (
    <>
      <div className="card-grid">
        {articles.map((article) => (
          <ArticleCard key={article._id} article={article} />
        ))}
      </div>
      <Pagination page={page} pages={pages} onChange={onPageChange} />
    </>
  );
}
