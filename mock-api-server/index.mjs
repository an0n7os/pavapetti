import express from 'express';
import cors from 'cors';
import { createClient } from '@supabase/supabase-js';
import dotenv from 'dotenv';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// Load environment variables from the root .env file
dotenv.config({ path: path.join(__dirname, '../.env') });

const app = express();
app.use(cors());
app.use(express.json({ limit: '50mb' }));
app.use(express.urlencoded({ limit: '50mb', extended: true }));
app.use((req, res, next) => {
  console.log(`${req.method} ${req.url}`);
  next();
});

// Supabase Client Setup
const supabaseUrl = process.env.SUPABASE_URL;
const supabaseKey = process.env.SUPABASE_ANON_KEY;
let supabase = null;
let isSupabaseConfigured = false;

if (supabaseUrl && supabaseKey && !supabaseUrl.includes('your-project-id')) {
  supabase = createClient(supabaseUrl, supabaseKey);
  isSupabaseConfigured = true;
  console.log('✅ Supabase connected successfully!');
} else {
  console.log('⚠️ Supabase URL/Key not found or using default placeholders. Falling back to In-Memory mock data.');
}

// --- In-Memory Caching for Supabase ---
let cachedProducts = null;
let cachedProductsTime = 0;
let cachedCategories = null;
let cachedCategoriesTime = 0;
const CACHE_DURATION_MS = 60000; // Cache for 60 seconds (1 minute)

function clearCache() {
  cachedProducts = null;
  cachedProductsTime = 0;
  cachedCategories = null;
  cachedCategoriesTime = 0;
}

// Recompute product counts from DB and update categories table
async function recomputeAndSaveCategoryCounts() {
  try {
    const { data: prods } = await supabase.from('products').select('category_id, category_name');
    const { data: cats } = await supabase.from('categories').select('id, name');
    if (!prods || !cats) return;

    const countById = {};
    cats.forEach(c => { countById[c.id] = 0; });
    prods.forEach(p => {
      if (p.category_id && countById[p.category_id] !== undefined) {
        countById[p.category_id]++;
      }
    });

    for (const [catId, count] of Object.entries(countById)) {
      await supabase.from('categories').update({ product_count: count }).eq('id', catId);
    }
    clearCache();
  } catch (err) {
    console.warn('⚠️ recomputeAndSaveCategoryCounts failed:', err.message);
  }
}

// Timeout helper to race database queries
async function queryWithTimeout(queryPromise, timeoutMs = 2500) {
  let timeoutId;
  const timeoutPromise = new Promise((_, reject) => {
    timeoutId = setTimeout(() => {
      reject(new Error('Query timeout'));
    }, timeoutMs);
  });

  try {
    const result = await Promise.race([queryPromise, timeoutPromise]);
    clearTimeout(timeoutId);
    return result;
  } catch (error) {
    clearTimeout(timeoutId);
    throw error;
  }
}

function getFallbackCategories() {
  return categories.map(c => {
    const catNameLower = (c.name || '').trim().toLowerCase();
    const matching = products.filter(p => {
      const pCatName = (p.categoryName || '').trim().toLowerCase();
      if (pCatName === catNameLower) return true;
      if (p.categoryId === c.id) return true;
      if (p.additionalCategoryNames && p.additionalCategoryNames.some(ac => (ac || '').trim().toLowerCase() === catNameLower)) return true;
      return false;
    });
    return {
      ...c,
      imageUrl: c.imageUrl || (matching.length > 0 ? matching[0].imageUrl : null),
      productCount: matching.length
    };
  });
}

// Stale-While-Revalidate Categories getter
async function getCategoriesData() {
  const now = Date.now();
  if (cachedCategories && (now - cachedCategoriesTime < CACHE_DURATION_MS)) {
    return cachedCategories;
  }

  const query = (async () => {
    const { data: catData, error: catError } = await supabase
      .from('categories')
      .select('*')
      .order('id', { ascending: true });
    if (catError) throw catError;

    const prods = await getProductsData();
    const mapped = catData.map(c => {
      const cat = mapCategoryFromDb(c);
      const catNameLower = (cat.name || '').trim().toLowerCase();
      const matchingProds = prods.filter(p => {
        const pCatName = (p.categoryName || '').trim().toLowerCase();
        if (pCatName === catNameLower) return true;
        if (p.categoryId === cat.id) return true;
        if (p.additionalCategoryNames && p.additionalCategoryNames.some(ac => (ac || '').trim().toLowerCase() === catNameLower)) return true;
        return false;
      });
      
      // Fallback imageUrl to first matching product image if category has no custom image
      const imageUrl = cat.imageUrl || (matchingProds.length > 0 ? matchingProds[0].imageUrl : null);
      
      return { 
        ...cat, 
        imageUrl,
        productCount: matchingProds.length 
      };
    });

    // Auto-create missing categories in DB if any new categoryName is found in products
    const existingCatNamesLower = new Set(catData.map(c => (c.name || '').trim().toLowerCase()));
    const missingCatNames = new Set();
    prods.forEach(p => {
      if (p.categoryName && p.categoryName.trim() && p.categoryName.trim() !== 'Uncategorized') {
        const trimmed = p.categoryName.trim();
        if (!existingCatNamesLower.has(trimmed.toLowerCase())) {
          missingCatNames.add(trimmed);
        }
      }
    });

    if (missingCatNames.size > 0) {
      let maxId = catData.reduce((max, c) => Math.max(max, Number(c.id) || 0), 0);
      for (const missingName of missingCatNames) {
        maxId++;
        const firstProd = prods.find(p => (p.categoryName || '').trim().toLowerCase() === missingName.toLowerCase());
        const newCatRow = {
          id: maxId,
          name: missingName,
          description: `${missingName} collection`,
          image_url: firstProd ? firstProd.imageUrl : null,
          product_count: prods.filter(p => (p.categoryName || '').trim().toLowerCase() === missingName.toLowerCase()).length
        };
        supabase.from('categories').insert([newCatRow]).then(() => clearCache()).catch(() => {});
      }
    }

    cachedCategories = mapped;
    cachedCategoriesTime = Date.now();
    return mapped;
  })();

  if (cachedCategories) {
    // If we have stale data, update it in the background and return it immediately
    query.catch(err => console.warn('⚠️ Background categories fetch failed:', err.message));
    return cachedCategories;
  }

  try {
    // No cache available - wait up to 8 seconds for real data
    return await queryWithTimeout(query, 8000);
  } catch (err) {
    console.warn(`⚠️ Categories query timed out or failed (${err.message}). Falling back to local mock categories.`);
    query.catch(() => {});
    return getFallbackCategories();
  }
}

// Stale-While-Revalidate Products getter
async function getProductsData() {
  const now = Date.now();
  if (cachedProducts && (now - cachedProductsTime < CACHE_DURATION_MS)) {
    return cachedProducts;
  }

  const query = supabase
    .from('products')
    .select('*')
    .order('id', { ascending: false })
    .then(({ data, error }) => {
      if (error) throw error;
      const mapped = data.map(mapProductFromDb);
      cachedProducts = mapped;
      cachedProductsTime = Date.now();
      return mapped;
    });

  if (cachedProducts) {
    // If we have stale data, update it in the background and return it immediately
    query.catch(err => console.warn('⚠️ Background products fetch failed:', err.message));
    return cachedProducts;
  }

  try {
    // No cache available - wait up to 8 seconds for real data
    return await queryWithTimeout(query, 8000);
  } catch (err) {
    console.warn(`⚠️ Products query timed out or failed (${err.message}). Falling back to local mock products.`);
    query.catch(() => {});
    return [...products];
  }
}

// --- Mappings between Local CamelCase and Supabase snake_case ---
function parseProductImages(rawImageUrl, rawImages) {
  const fromArray = Array.isArray(rawImages)
    ? rawImages.filter(u => typeof u === 'string' && u.trim().length > 0)
    : [];
  if (fromArray.length > 0) {
    const unique = Array.from(new Set(fromArray.map(u => u.trim())));
    return { imageUrl: unique[0], images: unique };
  }
  if (typeof rawImageUrl === 'string') {
    const trimmed = rawImageUrl.trim();
    if (trimmed.startsWith('[')) {
      try {
        const parsed = JSON.parse(trimmed);
        if (Array.isArray(parsed)) {
          const unique = Array.from(
            new Set(parsed.filter(u => typeof u === 'string' && u.trim().length > 0).map(u => u.trim()))
          );
          if (unique.length > 0) {
            return { imageUrl: unique[0], images: unique };
          }
        }
      } catch {}
    }
    if (trimmed) {
      return { imageUrl: trimmed, images: [trimmed] };
    }
  }
  return { imageUrl: '', images: [] };
}

function serializeProductImages(imageUrl, images) {
  const list = [];
  if (typeof imageUrl === 'string' && imageUrl.trim()) list.push(imageUrl.trim());
  if (Array.isArray(images)) {
    for (const img of images) {
      if (typeof img === 'string' && img.trim()) list.push(img.trim());
    }
  }
  const unique = Array.from(new Set(list));
  if (unique.length === 0) return '';
  if (unique.length === 1) return unique[0];
  return JSON.stringify(unique);
}

function mapProductFromDb(p) {
  if (!p) return null;
  const additionalIds = p.additional_category_ids
    ? (Array.isArray(p.additional_category_ids) ? p.additional_category_ids : JSON.parse(p.additional_category_ids))
    : [];
  const parsedImgs = parseProductImages(p.image_url, p.images);
  return {
    id: Number(p.id),
    name: p.name,
    description: p.description,
    price: Number(p.price),
    mrp: p.mrp ? Number(p.mrp) : undefined,
    imageUrl: parsedImgs.imageUrl,
    images: parsedImgs.images,
    categoryId: Number(p.category_id),
    categoryName: p.category_name,
    additionalCategoryIds: additionalIds.map(Number),
    additionalCategoryNames: p.additional_category_names || [],
    stock: Number(p.stock),
    material: p.material,
    size: p.size,
    featured: Boolean(p.featured),
    isVisible: Boolean(p.is_visible),
    isNewArrival: Boolean(p.is_new_arrival),
    createdAt: p.created_at
  };
}

function mapProductToDb(p) {
  if (!p) return null;
  const mapped = {};
  if (p.name !== undefined) mapped.name = p.name;
  if (p.description !== undefined) mapped.description = p.description;
  if (p.price !== undefined) mapped.price = p.price;
  if (p.mrp !== undefined) mapped.mrp = p.mrp;
  if (p.imageUrl !== undefined || p.images !== undefined) {
    mapped.image_url = serializeProductImages(p.imageUrl, p.images);
  }
  if (p.categoryId !== undefined) mapped.category_id = p.categoryId;
  if (p.categoryName !== undefined) mapped.category_name = p.categoryName;
  if (p.additionalCategoryIds !== undefined) mapped.additional_category_ids = JSON.stringify(p.additionalCategoryIds || []);
  if (p.additionalCategoryNames !== undefined) mapped.additional_category_names = p.additionalCategoryNames || [];
  if (p.stock !== undefined) mapped.stock = p.stock;
  if (p.material !== undefined) mapped.material = p.material;
  if (p.size !== undefined) mapped.size = p.size;
  if (p.featured !== undefined) mapped.featured = p.featured;
  if (p.isVisible !== undefined) mapped.is_visible = p.isVisible;
  if (p.isNewArrival !== undefined) mapped.is_new_arrival = p.isNewArrival;
  return mapped;
}

function mapCategoryFromDb(c) {
  if (!c) return null;
  return {
    id: Number(c.id),
    name: c.name,
    description: c.description,
    imageUrl: c.image_url,
    productCount: Number(c.product_count || 0)
  };
}

function mapCategoryToDb(c) {
  if (!c) return null;
  const mapped = {};
  if (c.name !== undefined) mapped.name = c.name;
  if (c.description !== undefined) mapped.description = c.description;
  if (c.imageUrl !== undefined) mapped.image_url = c.imageUrl;
  if (c.productCount !== undefined) mapped.product_count = c.productCount;
  return mapped;
}

// --- In-Memory Fallback Arrays ---
let categories = [
  { id: 1, name: "Pooja Category", description: "Sacred ritual oils, dhoop, and temple essentials", imageUrl: "/hero-brass.png", productCount: 12 },
  { id: 2, name: "Chains and Bracelets", description: "Sacred Karungali and Rudraksha silver-capped jewelry", imageUrl: "/karungali_mala.png", productCount: 15 },
  { id: 3, name: "Elephant Heritage", description: "Majestic Netipattams and wall-hanging elephant heads", imageUrl: "/elephant_head.png", productCount: 8 },
  { id: 4, name: "Heritage Textiles", description: "Premium Kasavu Mundu and traditional Kerala attire", imageUrl: "/hero-textile.png", productCount: 10 },
  { id: 5, name: "Miniatures & Mini Chenda", description: "Handcrafted miniature musical instruments and icons", imageUrl: "/hero-dance.png", productCount: 20 },
  { id: 6, name: "Fragrances & Organic Soap", description: "Temple-inspired scents and handmade organic soaps", imageUrl: "/kalabham_perfume.png", productCount: 8 },
];

let products = [
  // --- Pooja Category ---
  {
    id: 1,
    name: "Pure Pooja Oil (700ml)",
    description: "Premium blend pooja oil for daily temple rituals and lamp lighting. Smoke-free and long-lasting.",
    price: 0,
    mrp: 0,
    imageUrl: "/pooja_oil.png",
    categoryId: 1,
    categoryName: "Pooja Category",
    stock: 50,
    material: "Natural Oils",
    size: "700ml",
    featured: true,
    isVisible: true,
    isNewArrival: false
  },
  {
    id: 2,
    name: "Nithya Agnihotra Dhoop",
    description: "Traditional dhoop for daily pooja. 18 pieces per box. Purifies the atmosphere with a divine fragrance.",
    price: 0,
    mrp: 0,
    imageUrl: "/dhoop.png",
    categoryId: 1,
    categoryName: "Pooja Category",
    stock: 100,
    material: "Herbal Extract",
    size: "18 pcs",
    featured: false,
    isVisible: true,
    isNewArrival: true
  },

  // --- Chains and Bracelets ---
  {
    id: 3,
    name: "Karungali Pure Silver Mala (8mm)",
    description: "Original Karungali (Ebony wood) beads capped with 925 pure silver. A sacred shield for protection and clarity.",
    price: 0,
    mrp: 0,
    imageUrl: "/karungali_mala.png",
    categoryId: 2,
    categoryName: "Chains and Bracelets",
    stock: 5,
    material: "Ebony Wood & 925 Silver",
    size: "30 inch",
    featured: true,
    isVisible: true,
    isNewArrival: true
  },
  {
    id: 4,
    name: "Rudraksha Pure Silver Bracelet",
    description: "Authentic Rudraksha beads with pure silver casing. Designed for spiritual balance and modern elegance.",
    price: 0,
    mrp: 0,
    imageUrl: "/rudraksha_bracelet.webp",
    categoryId: 2,
    categoryName: "Chains and Bracelets",
    additionalCategoryIds: [1],
    additionalCategoryNames: ["Pooja Category"],
    stock: 15,
    material: "Rudraksha & 925 Silver",
    size: "Standard",
    featured: true,
    isVisible: true,
    isNewArrival: false
  },

  // --- Elephant Heritage ---
  {
    id: 5,
    name: "Ramachandran Wall Hanging Elephant Head",
    description: "Stunning 30-inch wall-hanging elephant head inspired by the legendary 'Thechikkottukavu Ramachandran'. Hand-painted with authentic textures.",
    price: 0,
    mrp: 0,
    imageUrl: "/elephant_head.png",
    categoryId: 3,
    categoryName: "Elephant Heritage",
    stock: 3,
    material: "High-density Fiber",
    size: "30 inch",
    featured: true,
    isVisible: true,
    isNewArrival: true
  },
  {
    id: 6,
    name: "Golden Netipattam (Small)",
    description: "Traditional elephant caparison for home decor. Handcrafted with shimmering gold-finish details and colorful tassels.",
    price: 0,
    mrp: 0,
    imageUrl: "/netipattam.png",
    categoryId: 3,
    categoryName: "Elephant Heritage",
    stock: 20,
    material: "Gold-finish Copper & Fabric",
    size: "14x10 inch",
    featured: false,
    isVisible: true,
    isNewArrival: false
  },

  // --- Heritage Textiles ---
  {
    id: 7,
    name: "Premium Blue Border Mundu",
    description: "Traditional Kerala Mundu with a sophisticated deep blue border. Woven from ultra-soft fine cotton for maximum comfort.",
    price: 0,
    mrp: 0,
    imageUrl: "/hero-textile.png",
    categoryId: 4,
    categoryName: "Heritage Textiles",
    stock: 40,
    material: "Fine Cotton",
    size: "4 meters",
    featured: true,
    isVisible: true,
    isNewArrival: true
  },
  {
    id: 8,
    name: "Black Theyyam Printed Mundu",
    description: "A bold statement piece featuring traditional Theyyam motifs. Perfect for cultural events and heritage gatherings.",
    price: 0,
    mrp: 0,
    imageUrl: "/theyyam_mundu.png",
    categoryId: 4,
    categoryName: "Heritage Textiles",
    stock: 25,
    material: "Hand-printed Cotton",
    size: "4 meters",
    featured: false,
    isVisible: true,
    isNewArrival: false
  },

  // --- Miniatures ---
  {
    id: 9,
    name: "Miniature Chenda (Traditional Drum)",
    description: "Perfectly detailed miniature of Kerala's iconic 'Chenda'. Hand-carved wood with authentic skin tensioning.",
    price: 0,
    mrp: 0,
    imageUrl: "/chenda.png",
    categoryId: 5,
    categoryName: "Miniatures & Mini Chenda",
    stock: 30,
    material: "Wood & Leather",
    size: "3 inch",
    featured: true,
    isVisible: true,
    isNewArrival: true
  },
  {
    id: 10,
    name: "Kathakali Face Stand (Small)",
    description: "Miniature hand-painted Kathakali face on a wooden stand. A classic Kerala souvenir for your bookshelf.",
    price: 0,
    mrp: 0,
    imageUrl: "/hero-dance.png",
    categoryId: 5,
    categoryName: "Miniatures & Mini Chenda",
    stock: 50,
    material: "Painted Wood",
    size: "12 inch",
    featured: true,
    isVisible: true,
    isNewArrival: false
  },

  // --- Fragrances ---
  {
    id: 11,
    name: "Divine Kalabham Perfume (50ml)",
    description: "A signature temple fragrance capturing the essence of sandalwood and divine rituals. Long-lasting and pure.",
    price: 0,
    mrp: 0,
    imageUrl: "/kalabham_perfume.png",
    categoryId: 6,
    categoryName: "Fragrances & Organic Soap",
    stock: 12,
    material: "Essential Oils",
    size: "50ml",
    featured: true,
    isVisible: true,
    isNewArrival: true
  },
  {
    id: 12,
    name: "Charcoal Organic Handmade Soap",
    description: "Detoxifying handmade soap with activated charcoal and traditional oils. Chemical-free and skin-friendly.",
    price: 0,
    mrp: 0,
    imageUrl: "/charcoal_soap.png",
    categoryId: 6,
    categoryName: "Fragrances & Organic Soap",
    stock: 40,
    material: "Activated Charcoal & Coconut Oil",
    size: "100g",
    featured: false,
    isVisible: true,
    isNewArrival: false
  },
  {
    id: 13,
    name: "Aranmula Kannadi Hand-Held",
    description: "Authentic metal mirror from Aranmula. A sacred object for prosperity and beauty. Hand-held model with traditional patterns.",
    price: 0,
    mrp: 0,
    imageUrl: "/aranmula_kannadi.png",
    categoryId: 3,
    categoryName: "Elephant Heritage",
    stock: 5,
    material: "Aranmula Metal Alloy",
    size: "5 inch",
    featured: true,
    isVisible: true,
    isNewArrival: true
  },
  {
    id: 14,
    name: "Valkannadi (Brass Hand Mirror)",
    description: "Hand-cast brass Valkannadi mirror, a symbol of prosperity and divine feminine energy, perfect for pooja rooms and wedding trousseaus.",
    price: 0,
    mrp: 0,
    imageUrl: "/hero-brass-v2.png",
    categoryId: 1,
    categoryName: "Pooja Category",
    stock: 15,
    material: "Hand-cast Brass",
    size: "8x4 inches",
    featured: false,
    isVisible: true,
    isNewArrival: true
  },
  {
    id: 15,
    name: "Premium Kasavu Saree (Silver Zari)",
    description: "Fine handwoven Kerala Kasavu saree with exquisite silver zari border. Crafted by traditional weavers of Balaramapuram.",
    price: 0,
    mrp: 0,
    imageUrl: "/kasavu-textile.png",
    categoryId: 4,
    categoryName: "Heritage Textiles",
    stock: 8,
    material: "Handloom Cotton & Silver Zari",
    size: "Free Size",
    featured: true,
    isVisible: true,
    isNewArrival: false
  },
  {
    id: 16,
    name: "Teakwood Kathakali Mask (Medium)",
    description: "Exquisitely hand-carved teakwood Kathakali mask showing the Pachha (noble) character, painted with natural pigments.",
    price: 0,
    mrp: 0,
    imageUrl: "/hero-dance-v2.png",
    categoryId: 5,
    categoryName: "Miniatures & Mini Chenda",
    stock: 6,
    material: "Teakwood",
    size: "15 inches",
    featured: false,
    isVisible: true,
    isNewArrival: true
  },
  {
    id: 17,
    name: "Nettoor Petti Royal Casket (Medium)",
    description: "Handcrafted rosewood Nettoor Petti with ornate brass work and velvet lining. A replica of royal Kerala jewelry boxes.",
    price: 0,
    mrp: 0,
    imageUrl: "/hero-box-v2.png",
    categoryId: 3,
    categoryName: "Elephant Heritage",
    stock: 4,
    material: "Rosewood & Brass",
    size: "12x8x8 inches",
    featured: true,
    isVisible: true,
    isNewArrival: false
  },
  {
    id: 18,
    name: "Traditional Brass Nilavilakku (Aduku Vilakku)",
    description: "Multi-layered traditional brass lamp (Nilavilakku) for auspicious occasions. Hand-polished to a warm golden glow.",
    price: 0,
    mrp: 0,
    imageUrl: "/hero-brass.png",
    categoryId: 1,
    categoryName: "Pooja Category",
    stock: 12,
    material: "Pure Brass",
    size: "18 inches",
    featured: false,
    isVisible: true,
    isNewArrival: true
  },
  {
    id: 19,
    name: "Spiritual Karungali Bracelet with Silver Beads",
    description: "Natural ebony wood (Karungali) beads bracelet accented with pure silver beads. Attracts positive energy and focus.",
    price: 0,
    mrp: 0,
    imageUrl: "/karungali_mala.png",
    categoryId: 2,
    categoryName: "Chains and Bracelets",
    stock: 25,
    material: "Ebony Wood & 925 Silver",
    size: "Elastic (Standard)",
    featured: true,
    isVisible: true,
    isNewArrival: true
  },
  {
    id: 20,
    name: "Handcrafted Miniature Snake Boat (Chundan Vallam)",
    description: "Miniature wooden replica of Kerala's famous snake boat (Chundan Vallam), detailed with tiny oarsmen and golden parasols.",
    price: 0,
    mrp: 0,
    imageUrl: "/hero-dance.png",
    categoryId: 5,
    categoryName: "Miniatures & Mini Chenda",
    stock: 10,
    material: "Rosewood",
    size: "24 inches",
    featured: false,
    isVisible: true,
    isNewArrival: true
  },
  {
    id: 21,
    name: "Divine Sandalwood (Chandan) Incense Cones",
    description: "Organic hand-rolled incense cones made from pure forest-sourced sandalwood paste and natural herbs.",
    price: 0,
    mrp: 0,
    imageUrl: "/kalabham_perfume.png",
    categoryId: 6,
    categoryName: "Fragrances & Organic Soap",
    stock: 80,
    material: "Sandalwood Paste & Herbs",
    size: "30 cones",
    featured: true,
    isVisible: true,
    isNewArrival: false
  },
  {
    id: 22,
    name: "Golden Theyyam Face Sculpture (Wall Mount)",
    description: "Magnificent Theyyam face wall sculpture, capturing the fierce divine expression with vibrant red and golden metal leaf detailing.",
    price: 0,
    mrp: 0,
    imageUrl: "/hero-dance-v2.png",
    categoryId: 5,
    categoryName: "Miniatures & Mini Chenda",
    stock: 5,
    material: "Terracotta & Metal Foil",
    size: "16x10 inches",
    featured: false,
    isVisible: true,
    isNewArrival: true
  },
  {
    id: 23,
    name: "Traditional Bell Metal Uruli (10 inch)",
    description: "Traditional bell metal Uruli vessel, ideal for floating flowers (Oottupura style) or traditional Ayurvedic preparations.",
    price: 0,
    mrp: 0,
    imageUrl: "/hero-brass-v2.png",
    categoryId: 1,
    categoryName: "Pooja Category",
    stock: 8,
    material: "Bell Metal (Bronze)",
    size: "10 inches diameter",
    featured: true,
    isVisible: true,
    isNewArrival: false
  }
];

categories = categories.map(c => ({
  ...c,
  imageUrl: c.imageUrl ? c.imageUrl.replace('.png', '.webp') : c.imageUrl
}));

products = products.map(p => ({
  ...p,
  imageUrl: p.imageUrl ? p.imageUrl.replace('.png', '.webp') : p.imageUrl,
  additionalCategoryIds: p.additionalCategoryIds || [],
  additionalCategoryNames: p.additionalCategoryNames || []
}));

// Merge compressed catalog products & categories from catalog-data.json
try {
  const catalogJsonPath = path.join(__dirname, 'catalog-data.json');
  if (fs.existsSync(catalogJsonPath)) {
    const catalogData = JSON.parse(fs.readFileSync(catalogJsonPath, 'utf8'));
    const existingCatByName = new Map(categories.map(c => [c.name.trim().toLowerCase(), c]));
    let nextCatId = categories.reduce((max, c) => Math.max(max, c.id), 0) + 1;

    for (const cat of (catalogData.categories || [])) {
      const key = (cat.name || '').trim().toLowerCase();
      if (key && !existingCatByName.has(key)) {
        const newCat = { ...cat, id: nextCatId++ };
        categories.push(newCat);
        existingCatByName.set(key, newCat);
      }
    }

    const existingProdNames = new Set(products.map(p => p.name.trim().toLowerCase()));
    let nextProdId = products.reduce((max, p) => Math.max(max, p.id), 0) + 1;

    for (const prod of (catalogData.products || [])) {
      const pKey = (prod.name || '').trim().toLowerCase();
      if (pKey && !existingProdNames.has(pKey)) {
        const catObj = existingCatByName.get((prod.categoryName || '').trim().toLowerCase());
        products.push({
          ...prod,
          id: nextProdId++,
          categoryId: catObj ? catObj.id : 1,
          additionalCategoryIds: [],
          additionalCategoryNames: []
        });
        existingProdNames.add(pKey);
      }
    }
    console.log(`📦 Loaded ${products.length} total products across ${categories.length} categories (including catalog-data.json).`);
  }
} catch (err) {
  console.warn('⚠️ Failed to load catalog-data.json:', err.message);
}

// --- Endpoints ---
app.get('/api/healthz', (req, res) => {
  res.json({ status: 'ok', database: isSupabaseConfigured ? 'supabase' : 'in-memory' });
});

app.get('/api/categories', async (req, res) => {
  if (isSupabaseConfigured) {
    const data = await getCategoriesData();
    return res.json(data);
  }
  return res.json(categories);
});

app.post('/api/categories', async (req, res) => {
  if (isSupabaseConfigured) {
    clearCache();
    try {
      const dbCategory = mapCategoryToDb({
        ...req.body,
        productCount: 0
      });

      const { data, error } = await supabase
        .from('categories')
        .insert([dbCategory])
        .select()
        .single();

      if (error) throw error;
      return res.status(201).json(mapCategoryFromDb(data));
    } catch (err) {
      console.warn('⚠️ Database error on category creation, falling back to local mock data:', err.message);
    }
  }
  const newCat = {
    ...req.body,
    id: categories.reduce((max, c) => Math.max(max, c.id), 0) + 1,
    productCount: 0
  };
  categories.push(newCat);
  res.status(201).json(newCat);
});

app.delete('/api/categories/:id', async (req, res) => {
  const idStr = req.params.id;
  if (isSupabaseConfigured) {
    clearCache();
    try {
      const { error } = await supabase
        .from('categories')
        .delete()
        .eq('id', idStr);

      if (error) throw error;
      return res.sendStatus(204);
    } catch (err) {
      console.warn('⚠️ Database error on category deletion, falling back to local mock data:', err.message);
    }
  }
  categories = categories.filter(c => c.id !== parseInt(idStr));
  res.sendStatus(204);
});

app.put('/api/categories/:id', async (req, res) => {
  const idStr = req.params.id;
  if (isSupabaseConfigured) {
    clearCache();
    try {
      const dbCategory = mapCategoryToDb(req.body);
      // Remove product_count from update payload - we manage it ourselves
      delete dbCategory.product_count;

      const { data, error } = await supabase
        .from('categories')
        .update(dbCategory)
        .eq('id', idStr)
        .select()
        .single();

      if (error) throw error;

      // Recompute product counts so the updated category reflects the right count
      recomputeAndSaveCategoryCounts().catch(() => {});

      // Return with live product count from DB
      const { data: prods } = await supabase.from('products').select('id').eq('category_id', idStr);
      const result = mapCategoryFromDb(data);
      result.productCount = prods ? prods.length : result.productCount;
      return res.json(result);
    } catch (err) {
      console.warn('⚠️ Database error on category update, falling back to local mock data:', err.message);
    }
  }
  const idx = categories.findIndex(c => c.id === parseInt(idStr));
  if (idx !== -1) {
    categories[idx] = { ...categories[idx], ...req.body };
    res.json(categories[idx]);
  } else {
    res.status(404).json({ error: 'Not found' });
  }
});

app.get('/api/products', async (req, res) => {
  const { category, search, featured, isNewArrival } = req.query;

  let allProducts = [];
  if (isSupabaseConfigured) {
    allProducts = await getProductsData();
  } else {
    allProducts = [...products];
  }

  let filtered = [...allProducts];
  if (category) {
    const targetCat = String(category).trim().toLowerCase();
    filtered = filtered.filter(p => {
      const pCatName = (p.categoryName || '').trim().toLowerCase();
      if (pCatName === targetCat) return true;
      if (p.additionalCategoryNames && p.additionalCategoryNames.some(ac => (ac || '').trim().toLowerCase() === targetCat)) return true;
      return false;
    });
  }
  if (search) {
    filtered = filtered.filter(p => p.name.toLowerCase().includes(search.toLowerCase()));
  }
  if (featured === 'true') {
    filtered = filtered.filter(p => p.featured);
  }
  if (isNewArrival === 'true') {
    filtered = filtered.filter(p => p.isNewArrival);
  }
  return res.json(filtered);
});

app.get('/api/products/:id', async (req, res) => {
  const idStr = req.params.id;

  if (isSupabaseConfigured) {
    if (cachedProducts) {
      const p = cachedProducts.find(p => p.id === parseInt(idStr));
      if (p) return res.json(p);
    }
    try {
      const query = supabase
        .from('products')
        .select('*')
        .eq('id', idStr)
        .single();

      const { data, error } = await queryWithTimeout(query, 2500);

      if (error) {
        if (error.code === 'PGRST116') {
          return res.status(404).json({ error: 'Not found' });
        }
        throw error;
      }
      return res.json(mapProductFromDb(data));
    } catch (err) {
      console.warn('⚠️ Database query error on product detail, falling back to local mock data:', err.message);
    }
  }
  const p = products.find(p => p.id === parseInt(idStr));
  return p ? res.json(p) : res.status(404).json({ error: 'Not found' });
});

app.post('/api/products', async (req, res) => {
  if (isSupabaseConfigured) {
    clearCache();
    try {
      let catName = "Uncategorized";
      const hasCategory = req.body.categoryId !== undefined && req.body.categoryId !== null && req.body.categoryId !== 0;
      
      if (hasCategory) {
        const { data: catData } = await supabase
          .from('categories')
          .select('name')
          .eq('id', req.body.categoryId)
          .single();
        catName = catData?.name || "Uncategorized";
      }

      const additionalCatIds = req.body.additionalCategoryIds || [];
      let additionalCatNames = [];
      if (additionalCatIds.length > 0) {
        const { data: addCatsData } = await supabase
          .from('categories')
          .select('name')
          .in('id', additionalCatIds);
        additionalCatNames = (addCatsData || []).map(c => c.name);
      }

      const dbProduct = mapProductToDb({
        ...req.body,
        categoryId: hasCategory ? req.body.categoryId : null,
        categoryName: catName,
        additionalCategoryIds: additionalCatIds,
        additionalCategoryNames: additionalCatNames
      });

      const { data, error } = await supabase
        .from('products')
        .insert([dbProduct])
        .select()
        .single();

      if (error) {
        console.error('❌ Supabase product creation error:', error);
        return res.status(400).json({ error: error.message });
      }

      // Recompute all category product counts from DB (most reliable)
      recomputeAndSaveCategoryCounts().catch(() => {});

      return res.status(201).json(mapProductFromDb(data));
    } catch (err) {
      console.error('⚠️ Database error on product creation:', err.message);
      return res.status(500).json({ error: err.message });
    }
  }
  const additionalCatIds = req.body.additionalCategoryIds || [];
  const additionalCatNames = additionalCatIds.map(id => categories.find(c => c.id === id)?.name).filter(Boolean);
  const newP = { 
    ...req.body, 
    id: products.reduce((max, p) => Math.max(max, p.id), 0) + 1, 
    createdAt: new Date().toISOString(),
    categoryName: categories.find(c => c.id === req.body.categoryId)?.name || "Uncategorized",
    additionalCategoryIds: additionalCatIds,
    additionalCategoryNames: additionalCatNames
  };
  products.push(newP);
  categories = categories.map(c => c.id === req.body.categoryId ? { ...c, productCount: c.productCount + 1 } : c);
  res.status(201).json(newP);
});

app.put('/api/products/:id', async (req, res) => {
  const idStr = req.params.id;

  if (isSupabaseConfigured) {
    clearCache();
    try {
      let catName = undefined;
      const hasCategory = req.body.categoryId !== undefined && req.body.categoryId !== null && req.body.categoryId !== 0;
      
      if (hasCategory) {
        const { data: catData } = await supabase
          .from('categories')
          .select('name')
          .eq('id', req.body.categoryId)
          .single();
        catName = catData?.name || "Uncategorized";
      } else if (req.body.categoryId === 0 || req.body.categoryId === null) {
        catName = "Uncategorized";
      }

      const additionalCatIds = req.body.additionalCategoryIds || [];
      let additionalCatNames = [];
      if (additionalCatIds.length > 0) {
        const { data: addCatsData } = await supabase
          .from('categories')
          .select('name')
          .in('id', additionalCatIds);
        additionalCatNames = (addCatsData || []).map(c => c.name);
      }

      const dbProduct = mapProductToDb({
        ...req.body,
        categoryId: hasCategory ? req.body.categoryId : (req.body.categoryId === 0 || req.body.categoryId === null ? null : undefined),
        ...(catName !== undefined ? { categoryName: catName } : {}),
        additionalCategoryIds: additionalCatIds,
        additionalCategoryNames: additionalCatNames
      });

      const { data, error } = await supabase
        .from('products')
        .update(dbProduct)
        .eq('id', idStr)
        .select()
        .single();

      if (error) {
        console.error('❌ Supabase product update error:', error);
        return res.status(400).json({ error: error.message });
      }

      // Recompute all category product counts from DB
      recomputeAndSaveCategoryCounts().catch(() => {});

      return res.json(mapProductFromDb(data));
    } catch (err) {
      console.error('⚠️ Database error on product update:', err.message);
      return res.status(500).json({ error: err.message });
    }
  }
  const idx = products.findIndex(p => p.id === parseInt(idStr));
  if (idx !== -1) {
    const oldCatId = products[idx].categoryId;
    const newCatId = req.body.categoryId;
    const catName = categories.find(c => c.id === newCatId)?.name || "Uncategorized";
    const additionalCatIds = req.body.additionalCategoryIds || [];
    const additionalCatNames = additionalCatIds.map(id => categories.find(c => c.id === id)?.name).filter(Boolean);
    products[idx] = { 
      ...products[idx], 
      ...req.body, 
      categoryName: catName,
      additionalCategoryIds: additionalCatIds,
      additionalCategoryNames: additionalCatNames
    };
    if (oldCatId !== newCatId && newCatId !== undefined) {
      categories = categories.map(c => {
        if (c.id === oldCatId) return { ...c, productCount: Math.max(0, c.productCount - 1) };
        if (c.id === newCatId) return { ...c, productCount: c.productCount + 1 };
        return c;
      });
    }
    res.json(products[idx]);
  } else {
    res.status(404).json({ error: 'Not found' });
  }
});

app.delete('/api/products/:id', async (req, res) => {
  const idStr = req.params.id;

  if (isSupabaseConfigured) {
    clearCache();
    try {
      // Get category ID first to decrement count later if wanted
      const { data: prodData } = await supabase
        .from('products')
        .select('category_id')
        .eq('id', idStr)
        .single();

      const { error } = await supabase
        .from('products')
        .delete()
        .eq('id', idStr);

      if (error) throw error;

      // Recompute all category product counts from DB
      recomputeAndSaveCategoryCounts().catch(() => {});

      return res.sendStatus(204);
    } catch (err) {
      console.warn('⚠️ Database error on product deletion, falling back to local mock data:', err.message);
    }
  }
  const p = products.find(p => p.id === parseInt(idStr));
  if (p) {
    categories = categories.map(c => c.id === p.categoryId ? { ...c, productCount: Math.max(0, c.productCount - 1) } : c);
  }
  products = products.filter(p => p.id !== parseInt(idStr));
  res.sendStatus(204);
});

app.get('/api/dashboard/stats', async (req, res) => {
  if (isSupabaseConfigured) {
    try {
      const allProds = await getProductsData();
      const allCats = await getCategoriesData();

      const totalProducts = allProds.length;
      const totalCategories = allCats.length;
      const featuredProducts = allProds.filter(p => p.featured).length;
      const lowStockProducts = allProds.filter(p => p.stock < 5).length;
      const recentProducts = allProds.slice(0, 5);

      return res.json({
        totalProducts,
        totalCategories,
        featuredProducts,
        lowStockProducts,
        recentProducts
      });
    } catch (err) {
      console.warn('⚠️ Database query error on dashboard stats, falling back to local mock data:', err.message);
    }
  }
  res.json({
    totalProducts: products.length,
    totalCategories: categories.length,
    featuredProducts: products.filter(p => p.featured).length,
    lowStockProducts: products.filter(p => p.stock < 5).length,
    recentProducts: [...products].sort((a, b) => b.id - a.id).slice(0, 5)
  });
});

app.get('/api/dashboard/featured', async (req, res) => {
  if (isSupabaseConfigured) {
    try {
      const allProds = await getProductsData();
      return res.json(allProds.filter(p => p.featured));
    } catch (err) {
      console.warn('⚠️ Database query error on featured products, falling back to local mock data:', err.message);
    }
  }
  res.json(products.filter(p => p.featured));
});

const PORT = 8081;
app.listen(PORT, '0.0.0.0', () => {
  console.log(`Mock API Server listening on port ${PORT}`);
});

