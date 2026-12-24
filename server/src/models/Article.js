import mongoose from 'mongoose';

const articleSchema = new mongoose.Schema(
  {
    title: { type: String, required: true, trim: true },
    slug: { type: String, required: true, unique: true, index: true },
    summary: { type: String, required: true },
    content: { type: String, required: true },
    category: { type: String, required: true, index: true },
    author: { type: String, required: true },
    image: { type: String, default: '' },
    gallery: {
      type: [
        {
          url: { type: String, required: true },
          caption: { type: String, default: '' },
        },
      ],
      default: [],
    },
    tags: { type: [String], default: [] },
    views: { type: Number, default: 0 },
    featured: { type: Boolean, default: false },
    publishedAt: { type: Date, default: Date.now, index: true },
  },
  { timestamps: true }
);

export default mongoose.model('Article', articleSchema);
