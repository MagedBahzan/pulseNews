import { Link } from 'react-router-dom';

export default function NotFoundPage() {
  return (
    <div className="container not-found">
      <span className="not-found-code">404</span>
      <h1>Page not found</h1>
      <p>The page you are looking for doesn&rsquo;t exist or may have been moved.</p>
      <Link to="/" className="btn btn-accent">
        Back to home
      </Link>
    </div>
  );
}
