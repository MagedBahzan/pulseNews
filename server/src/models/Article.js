import mongoose from 'mongoose';

const galleryItemSchema = new mongoose.Schema(
  {
    url: { type: String, required: true },
    caption: { type: String, default: '' },
  },
  { _id: false }
);

const articleContentSchema = new mongoose.Schema(
  {
    title: { type: String, required: true, trim: true },
    slug: { type: String, required: true },
    summary: { type: String, required: true },
    content: { type: String, required: true },
    category: { type: String, required: true },
    author: { type: String, required: true },
    image: { type: String, default: '' },
    gallery: { type: [galleryItemSchema], default: [] },
    tags: { type: [String], default: [] },
  },
  { _id: false }
);

const articleSchema = new mongoose.Schema(
  {
    title: { type: String, required: true, trim: true },
    slug: { type: String, required: true, unique: true, index: true },
    summary: { type: String, required: true },
    content: { type: String, required: true },
    category: { type: String, required: true, index: true },
    author: { type: String, required: true },
    image: { type: String, default: '' },
    gallery: { type: [galleryItemSchema], default: [] },
    tags: { type: [String], default: [] },
    views: { type: Number, default: 0 },
    featured: { type: Boolean, default: false },
    publishedAt: { type: Date, default: Date.now, index: true },

    // Moderation / ownership fields used by the studio API. Never exposed by public routes.
    status: { type: String, enum: ['published', 'pending', 'rejected'], default: 'published', index: true },
    submittedBy: { type: String, default: null },
    submittedByName: { type: String, default: null },
    submittedAt: { type: Date, default: null },
    reviewedBy: { type: String, default: null },
    reviewedAt: { type: Date, default: null },
    rejectionReason: { type: String, default: '' },
    createdBy: { type: String, default: null },
    createdByName: { type: String, default: null },
    updatedBy: { type: String, default: null },
    updatedByName: { type: String, default: null },
    pendingRevision: { type: articleContentSchema, default: null },
  },
  { timestamps: true }
);

export default mongoose.model('Article', articleSchema);
