import mongoose from "mongoose";

const productSchema = new mongoose.Schema(
  {
    title: {
      type: String,
      required: true,
    },

    slug: {
      type: String,
      trim: true,
      lowercase: true,
      maxlength: 160,
      match: /^[a-z0-9]+(?:-[a-z0-9]+)*$/,
      unique: true,
      sparse: true,
    },

    // Stable identity for sample combos; independent of editable title and URL slug.
    samplePackCode: {
      type: String,
      enum: ["", "sample-combo-1", "sample-combo-2", "sample-combo-3"],
      default: "",
      index: true,
    },

    // Admin-controlled storefront ordering: lower numbers appear first.
    displayOrder: {
      type: Number,
      default: 9999,
      min: 1,
    },

    description: {
      type: String,
      required: true,
    },

    category: {
      type: String,
      required: true,
    },

    subcategory: {
  type: String,
},

    price: {
      type: Number,
      required: true,
    },

    // Optional crossed/MRP-style price shown on the storefront.
    // The actual selling price remains `price`.
    cutPrice: {
      type: Number,
      default: null,
    },

    stock: {
      type: Number,
      default: 0,
    },
    keyBenefits: [
  {
    type: String,
  },
],

variants: [
  {
    size: {
      type: String,
    },

   price: {
  type: Number,
  default: null,
},

cutPrice: {
  type: Number,
  default: null,
},

stock: {
  type: Number,
  default: 0,
},

sku: {
  type: String,
  default: null,
},
  },
],

uses: [
  {
    image: String,
    title: String,
    description: String,
  },
],

nutritionalInformation: {
  type: String,
},

ingredients: {
  type: String,
},

labReports: [
  {
    type: String,
  },
],

    images: [
      {
        type: String,
      },
    ],

    isActive: {
      type: Boolean,
      default: true,
    },
  },
  {
    timestamps: true,
  }
 
);

export default mongoose.model("Product", productSchema);