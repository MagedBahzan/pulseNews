import { handleImageError } from './components/ArticleCard.jsx';
import { isSafeImageUrl } from './safeUrl.js';

const IMAGE_BLOCK = /^!\[([^\]]*)\]\(([^)\s]+)\)$/;

export function parseArticleBody(content = '') {
  const blocks = [];
  const chunks = String(content).replace(/\r\n/g, '\n').split(/\n\s*\n/);

  for (const chunk of chunks) {
    const text = chunk.trim();
    if (!text) continue;

    const image = text.match(IMAGE_BLOCK);
    if (image) {
      if (isSafeImageUrl(image[2])) {
        blocks.push({ type: 'image', caption: image[1].trim(), url: image[2] });
      } else {
        blocks.push({ type: 'paragraph', text });
      }
      continue;
    }

    if (/^##\s+/.test(text)) {
      blocks.push({ type: 'heading', text: text.replace(/^##\s+/, '').trim() });
      continue;
    }

    const lines = text.split('\n').map((line) => line.trim()).filter(Boolean);
    if (lines.length && lines.every((line) => line.startsWith('>'))) {
      blocks.push({ type: 'quote', text: lines.map((line) => line.replace(/^>\s?/, '')).join(' ').trim() });
      continue;
    }

    blocks.push({ type: 'paragraph', text: lines.join(' ') });
  }

  return blocks;
}

function renderInline(text, keyPrefix = 'i') {
  const pattern = /\*\*([^*]+)\*\*|\*([^*]+)\*/g;
  const nodes = [];
  let last = 0;
  let match;
  let key = 0;

  while ((match = pattern.exec(text))) {
    if (match.index > last) nodes.push(text.slice(last, match.index));
    if (match[1] != null) {
      nodes.push(<strong key={`${keyPrefix}-${key++}`}>{match[1]}</strong>);
    } else {
      nodes.push(<em key={`${keyPrefix}-${key++}`}>{match[2]}</em>);
    }
    last = pattern.lastIndex;
  }
  if (last < text.length) nodes.push(text.slice(last));
  return nodes;
}

export function ArticleBody({ content }) {
  const blocks = parseArticleBody(content);
  return blocks.map((block, index) => {
    if (block.type === 'heading') {
      return (
        <h2 key={index} className="article-subheading">
          {renderInline(block.text, `h${index}`)}
        </h2>
      );
    }
    if (block.type === 'quote') {
      return (
        <blockquote key={index} className="article-quote">
          <p>{renderInline(block.text, `q${index}`)}</p>
        </blockquote>
      );
    }
    if (block.type === 'image') {
      return (
        <figure key={index} className="article-inline-figure">
          <img src={block.url} alt={block.caption || ''} loading="lazy" onError={handleImageError} />
          {block.caption && <figcaption>{block.caption}</figcaption>}
        </figure>
      );
    }
    return <p key={index}>{renderInline(block.text, `p${index}`)}</p>;
  });
}

export function ArticleGallery({ images }) {
  if (!images?.length) return null;
  return (
    <section className="article-gallery" aria-label="Photo gallery">
      <h2 className="article-subheading gallery-heading">Photo gallery</h2>
      <div className={`gallery-grid${images.length === 1 ? ' gallery-grid-single' : ''}`}>
        {safeImages.map((item, index) => (
          <figure key={`${item.url}-${index}`} className="gallery-item">
            <img
              src={item.url}
              alt={item.caption || `Gallery image ${index + 1}`}
              loading="lazy"
              onError={handleImageError}
            />
            {item.caption && <figcaption>{item.caption}</figcaption>}
          </figure>
        ))}
      </div>
    </section>
  );
}
