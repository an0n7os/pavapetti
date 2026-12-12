import React, { useState, useEffect, useMemo, useCallback, useRef } from "react";
import { motion, AnimatePresence } from "framer-motion";
import { Search, SlidersHorizontal, X, Star, ArrowUpRight } from "lucide-react";
import { Link, useLocation, useSearch } from "wouter";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import Navbar from "@/components/Navbar";
import Footer from "@/components/Footer";
import ProductCard from "@/components/ProductCard";
import Magnetic from "@/components/Magnetic";
import { useListProducts, useListCategories, getListProductsQueryKey, getListCategoriesQueryKey } from "@workspace/api-client-react";

export default function Products() {
  const [, setLocation] = useLocation();
  const searchString = useSearch();

  const urlParams = useMemo(() => new URLSearchParams(searchString), [searchString]);
  const activeCategory = urlParams.get("category") ?? "";
  const search = urlParams.get("search") ?? "";
  const featuredOnly = urlParams.get("featured") === "true" ? true : undefined;

  const [inputValue, setInputValue] = useState(search);

  useEffect(() => {
    setInputValue(search);
  }, [search]);

  const updateUrlFilters = useCallback(
    (next: { category?: string; search?: string; featured?: boolean | undefined }) => {
      const nextParams = new URLSearchParams();
      const catVal = next.category !== undefined ? next.category : activeCategory;
      const searchVal = next.search !== undefined ? next.search : search;
      const featVal = next.featured !== undefined ? next.featured : featuredOnly;

      if (catVal) nextParams.set("category", catVal);
      if (searchVal) nextParams.set("search", searchVal);
      if (featVal) nextParams.set("featured", "true");

      const qs = nextParams.toString();
      setLocation(qs ? `/products?${qs}` : "/products");
    },
    [activeCategory, search, featuredOnly, setLocation]
  );

  const setActiveCategory = useCallback(
    (category: string) => updateUrlFilters({ category }),
    [updateUrlFilters]
  );

  const setFeaturedOnly = useCallback(
    (featured: boolean | undefined) => updateUrlFilters({ featured }),
    [updateUrlFilters]
  );

  const { data: categories, isSuccess: isCategoriesSuccess } = useListCategories({
    query: {
      queryKey: getListCategoriesQueryKey(),
      placeholderData: () => {
        try {
          const cached = localStorage.getItem("cached-categories");
          if (cached) return JSON.parse(cached);
        } catch {}
        return undefined;
      }
    }
  });

  const baseParams = {
    ...(activeCategory ? { category: activeCategory } : {}),
    ...(featuredOnly ? { featured: featuredOnly } : {}),
  };

  const { data: products, isLoading, isSuccess } = useListProducts(
    Object.keys(baseParams).length > 0 ? baseParams : undefined,
    {
      query: {
        queryKey: getListProductsQueryKey(Object.keys(baseParams).length > 0 ? baseParams : undefined),
        placeholderData: () => {
          try {
            const cached = localStorage.getItem("cached-products");
            if (cached) {
              let parsed = JSON.parse(cached);
              if (activeCategory) {
                const targetCat = activeCategory.trim().toLowerCase();
                parsed = parsed.filter((p: any) =>
                  (p.categoryName || "").trim().toLowerCase() === targetCat ||
                  (p.additionalCategoryNames && p.additionalCategoryNames.some((ac: string) => (ac || "").trim().toLowerCase() === targetCat))
                );
              }
              if (featuredOnly) {
                parsed = parsed.filter((p: any) => Boolean(p.featured));
              }
              return parsed;
            }
          } catch {}
          return undefined;
        }
      }
    }
  );

  useEffect(() => {
    if (isSuccess && products && !activeCategory && !featuredOnly) {
      localStorage.setItem("cached-products", JSON.stringify(products));
    }
  }, [products, isSuccess, activeCategory, featuredOnly]);

  useEffect(() => {
    if (isCategoriesSuccess && categories) {
      localStorage.setItem("cached-categories", JSON.stringify(categories));
    }
  }, [categories, isCategoriesSuccess]);

  const [showSuggestions, setShowSuggestions] = useState(false);
  const [activeSuggestionIdx, setActiveSuggestionIdx] = useState(-1);
  const searchContainerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const handleClickOutside = (e: MouseEvent) => {
      if (searchContainerRef.current && !searchContainerRef.current.contains(e.target as Node)) {
        setShowSuggestions(false);
      }
    };
    document.addEventListener("mousedown", handleClickOutside);
    return () => document.removeEventListener("mousedown", handleClickOutside);
  }, []);

  const handleSearch = (e: React.FormEvent) => {
    e.preventDefault();
    setShowSuggestions(false);
    updateUrlFilters({ search: inputValue.trim() });
  };

  const clearFilters = () => {
    setInputValue("");
    setShowSuggestions(false);
    setLocation("/products");
  };

  const liveQuery = inputValue.trim().toLowerCase();
  const hasFilters = Boolean(liveQuery || search || activeCategory || featuredOnly);

  // Filter out hidden products, filter per-letter on every keystroke, and show newest additions first
  const sortedProducts = useMemo(() => {
    const list = (Array.isArray(products) ? products : []).filter((p: any) => p.isVisible !== false);
    const filtered = !liveQuery
      ? list
      : list.filter((p: any) => {
          const name = (p.name || "").toLowerCase();
          const cat = (p.categoryName || "").toLowerCase();
          const material = (p.material || "").toLowerCase();
          const addCats = Array.isArray(p.additionalCategoryNames)
            ? p.additionalCategoryNames.some((ac: string) => (ac || "").toLowerCase().includes(liveQuery))
            : false;
          return name.includes(liveQuery) || cat.includes(liveQuery) || material.includes(liveQuery) || addCats;
        });

    return [...filtered].sort((a: any, b: any) => {
      if (liveQuery) {
        const aStarts = (a.name || "").toLowerCase().startsWith(liveQuery) ? 1 : 0;
        const bStarts = (b.name || "").toLowerCase().startsWith(liveQuery) ? 1 : 0;
        if (aStarts !== bStarts) return bStarts - aStarts;
      }
      return (Number(b.id) || 0) - (Number(a.id) || 0);
    });
  }, [products, liveQuery]);

  const suggestions = useMemo(() => {
    if (!liveQuery) return [];
    return sortedProducts.slice(0, 8);
  }, [sortedProducts, liveQuery]);

  const highlightMatch = (text: string, query: string) => {
    if (!query) return text;
    const idx = text.toLowerCase().indexOf(query);
    if (idx === -1) return text;
    return (
      <>
        {text.slice(0, idx)}
        <span className="text-primary font-bold bg-primary/10 px-0.5 rounded">{text.slice(idx, idx + query.length)}</span>
        {text.slice(idx + query.length)}
      </>
    );
  };

  return (
    <div className="min-h-screen bg-background">
      <Navbar />

      {/* Page header — Editorial Sandalwood Gradient */}
      <div className="bg-gradient-to-b from-[#f9f7f4] to-[#f4f0ea] pt-28 pb-20 px-6 border-b border-primary/5">
        <div className="max-w-7xl mx-auto text-center relative">
          {/* Decorative Subtle Accent */}
          <div className="absolute inset-0 flex items-center justify-center pointer-events-none opacity-20">
            <span className="font-serif text-[12vw] text-primary/5 italic select-none">Heritage</span>
          </div>

          <motion.div
            initial={{ opacity: 0, y: -10 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.8 }}
            className="relative z-10"
          >
            <p className="text-primary text-[10px] tracking-[0.6em] uppercase font-black mb-4">
              Our Collection
            </p>
            <h1 className="font-serif text-5xl md:text-7xl font-light text-foreground mb-6 tracking-tight leading-[1.15]">
              Explore <span className="italic text-primary">Masterpieces</span>
            </h1>
            <p className="text-muted-foreground/80 text-sm md:text-base font-light tracking-wide max-w-2xl mx-auto leading-relaxed">
              {isLoading ? "Loading collection..." : (
                <>
                  A handpicked collection of <strong className="text-foreground font-semibold">{sortedProducts.length} authentic Kerala artifacts</strong>. 
                  Each piece represents generations of master-craftsman devotion and ancient geometries.
                </>
              )}
            </p>
          </motion.div>
        </div>
      </div>

      <div className="max-w-7xl mx-auto px-6 sm:px-8 lg:px-12 py-16">
        {/* Search + filters — Ultra Premium Layout */}
        <div className="flex flex-col gap-8 md:gap-12 mb-16">
          {/* Main Search Row */}
          <div className="flex flex-col lg:flex-row items-center gap-4 lg:gap-6 w-full">
            <div ref={searchContainerRef} className="relative flex-1 w-full">
              <form onSubmit={handleSearch} className="relative w-full group">
                <Search size={16} className="absolute left-4 md:left-5 top-1/2 -translate-y-1/2 text-primary opacity-40 group-focus-within:opacity-80 transition-opacity" />
                <input
                  placeholder="Search the archives..."
                  value={inputValue}
                  onFocus={() => setShowSuggestions(true)}
                  onChange={(e) => {
                    const val = e.target.value;
                    setInputValue(val);
                    setShowSuggestions(true);
                    setActiveSuggestionIdx(-1);
                    if (!val.trim() && search) {
                      updateUrlFilters({ search: "" });
                    }
                  }}
                  onKeyDown={(e) => {
                    if (!showSuggestions || suggestions.length === 0) return;
                    if (e.key === "ArrowDown") {
                      e.preventDefault();
                      setActiveSuggestionIdx((prev) => (prev + 1) % suggestions.length);
                    } else if (e.key === "ArrowUp") {
                      e.preventDefault();
                      setActiveSuggestionIdx((prev) => (prev <= 0 ? suggestions.length - 1 : prev - 1));
                    } else if (e.key === "Escape") {
                      setShowSuggestions(false);
                    } else if (e.key === "Enter" && activeSuggestionIdx >= 0 && suggestions[activeSuggestionIdx]) {
                      e.preventDefault();
                      setShowSuggestions(false);
                      setLocation(`/product/${suggestions[activeSuggestionIdx].id}`);
                    }
                  }}
                  autoComplete="off"
                  className="w-full bg-[#f9f7f4] border border-primary/5 group-hover:border-primary/10 rounded-2xl py-4 md:py-5 pl-12 md:pl-14 pr-28 md:pr-40 text-xs md:text-sm tracking-wide focus:border-primary/30 focus:ring-1 focus:ring-primary/10 transition-all outline-none shadow-sm"
                  data-testid="input-search"
                />
                <div className="absolute right-2 md:right-3 top-1/2 -translate-y-1/2 flex items-center gap-1.5">
                  {inputValue && (
                    <button
                      type="button"
                      aria-label="Clear search"
                      onClick={() => {
                        setInputValue("");
                        setShowSuggestions(false);
                        setActiveSuggestionIdx(-1);
                        if (search) updateUrlFilters({ search: "" });
                      }}
                      className="p-1.5 rounded-full text-muted-foreground hover:text-foreground hover:bg-black/5 transition-colors"
                    >
                      <X size={14} />
                    </button>
                  )}
                  <Magnetic>
                    <Button type="submit" className="bg-primary text-primary-foreground text-[9px] md:text-[10px] font-black tracking-widest uppercase px-4 md:px-6 py-2 md:py-2.5 rounded-xl h-auto hover:bg-primary/90 transition-all">
                      Search
                    </Button>
                  </Magnetic>
                </div>
              </form>

              {/* Live Typeahead Suggestions Dropdown */}
              <AnimatePresence>
                {showSuggestions && liveQuery.length > 0 && (
                  <motion.div
                    initial={{ opacity: 0, y: 6 }}
                    animate={{ opacity: 1, y: 0 }}
                    exit={{ opacity: 0, y: 6 }}
                    transition={{ duration: 0.15 }}
                    className="absolute left-0 right-0 top-full mt-2 z-40 bg-white border border-primary/10 rounded-2xl shadow-2xl overflow-hidden max-h-[380px] overflow-y-auto"
                    data-testid="search-suggestions"
                  >
                    {suggestions.length > 0 ? (
                      <div className="divide-y divide-stone-100">
                        <div className="px-4 py-2 bg-[#f9f7f4] flex items-center justify-between text-[10px] font-black tracking-[0.2em] uppercase text-muted-foreground">
                          <span>Matching Artifacts ({sortedProducts.length})</span>
                          <span>Click to view</span>
                        </div>
                        {suggestions.map((item: any, idx: number) => (
                          <Link
                            key={item.id}
                            href={`/product/${item.id}`}
                            onClick={() => setShowSuggestions(false)}
                            className={`flex items-center gap-3.5 px-4 py-3 transition-colors ${
                              idx === activeSuggestionIdx ? "bg-primary/8" : "hover:bg-[#f9f7f4]"
                            }`}
                          >
                            <img
                              src={item.imageUrl}
                              alt={item.name}
                              className="w-11 h-11 rounded-xl object-cover bg-stone-100 border border-stone-200/70 shrink-0"
                              onError={(e) => {
                                e.currentTarget.src = "/catalog/adiyogi-shiva-statue-black-gold.webp";
                              }}
                            />
                            <div className="min-w-0 flex-1">
                              <p className="text-xs sm:text-sm font-medium text-foreground truncate">
                                {highlightMatch(item.name || "", liveQuery)}
                              </p>
                              <p className="text-[10px] font-bold tracking-wider uppercase text-muted-foreground truncate mt-0.5">
                                {highlightMatch(item.categoryName || "Artifact", liveQuery)}
                              </p>
                            </div>
                            <div className="flex items-center gap-2 shrink-0">
                              <span className="text-xs font-bold text-primary">
                                ₹{Number(item.price ?? 0).toLocaleString("en-IN")}
                              </span>
                              <ArrowUpRight size={14} className="text-muted-foreground/50" />
                            </div>
                          </Link>
                        ))}
                      </div>
                    ) : (
                      <div className="px-4 py-6 text-center text-xs text-muted-foreground">
                        No products matching "<strong className="text-foreground">{inputValue}</strong>"
                      </div>
                    )}
                  </motion.div>
                )}
              </AnimatePresence>
            </div>

            <div className="flex items-center gap-4 shrink-0 w-full lg:w-auto justify-end">
              <Magnetic>
                <Button
                  variant="outline"
                  onClick={() => setFeaturedOnly(featuredOnly ? undefined : true)}
                  className={`rounded-2xl border-primary/10 hover:border-primary/35 py-4 md:py-5 px-5 md:px-6 text-[9px] md:text-[10px] font-black tracking-widest uppercase transition-all shadow-sm h-auto ${featuredOnly ? "bg-primary text-primary-foreground border-primary" : "bg-white hover:bg-[#f9f7f4]"}`}
                  data-testid="button-filter-featured"
                >
                  <Star size={12} className={featuredOnly ? "fill-current mr-2" : "mr-2 text-primary"} />
                  {featuredOnly ? "Featured Pieces" : "Featured Only"}
                </Button>
              </Magnetic>
              
              {hasFilters && (
                <Magnetic>
                  <Button
                    variant="ghost"
                    onClick={clearFilters}
                    className="text-[9px] md:text-[10px] font-black tracking-widest uppercase text-muted-foreground hover:text-destructive py-4 md:py-5 px-4 h-auto"
                    data-testid="button-clear-filters"
                  >
                    Reset Archive
                  </Button>
                </Magnetic>
              )}
            </div>
          </div>

          {/* Category Navigation — Horizontal Pills */}
          <div className="relative w-full border-b border-primary/5 pb-4">
            <div className="flex items-center gap-3 overflow-x-auto no-scrollbar scroll-smooth w-full px-1 py-1">
              <button
                onClick={() => setActiveCategory("")}
                className={`text-[10px] md:text-[11px] font-black tracking-[0.2em] uppercase whitespace-nowrap transition-all px-5 md:px-6 py-2.5 md:py-3 rounded-full ${
                  activeCategory === "" 
                    ? "bg-secondary text-secondary-foreground shadow-lg shadow-secondary/15" 
                    : "bg-[#f9f7f4] text-muted-foreground/60 hover:text-primary border border-primary/5 hover:border-primary/15"
                }`}
              >
                All Products
              </button>
              {(Array.isArray(categories) ? categories : []).map((cat: any) => (
                <button
                  key={cat.id}
                  onClick={() => setActiveCategory(cat.name)}
                  className={`text-[10px] md:text-[11px] font-black tracking-[0.2em] uppercase whitespace-nowrap transition-all px-5 md:px-6 py-2.5 md:py-3 rounded-full ${
                    activeCategory === cat.name 
                      ? "bg-secondary text-secondary-foreground shadow-lg shadow-secondary/15" 
                      : "bg-[#f9f7f4] text-muted-foreground/60 hover:text-primary border border-primary/5 hover:border-primary/15"
                  }`}
                >
                  {cat.name}
                </button>
              ))}
            </div>
          </div>
        </div>

        {/* Active filter badges */}
        {hasFilters && (
          <motion.div 
            initial={{ opacity: 0, y: -5 }}
            animate={{ opacity: 1, y: 0 }}
            className="flex gap-2 flex-wrap mb-10"
          >
            {(liveQuery || search) && (
              <Badge variant="secondary" className="gap-2 rounded-full px-4 py-2 border border-primary/10 bg-primary/5 text-primary text-xs font-medium">
                Search: <strong className="font-bold">"{inputValue.trim() || search}"</strong>
              </Badge>
            )}
            {activeCategory && (
              <Badge variant="secondary" className="gap-2 rounded-full px-4 py-2 border border-primary/10 bg-primary/5 text-primary text-xs font-medium">
                Collection: <strong className="font-bold">{activeCategory}</strong>
              </Badge>
            )}
            {featuredOnly && (
              <Badge variant="secondary" className="gap-2 rounded-full px-4 py-2 border border-primary/10 bg-primary/5 text-primary text-xs font-medium">
                ⭐ <strong className="font-bold">Featured Items</strong>
              </Badge>
            )}
          </motion.div>
        )}

        {/* Products Grid — Luxury Spacing */}
        {isLoading ? (
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-x-6 gap-y-16">
            {Array.from({ length: 8 }).map((_, i) => (
              <div key={i} className="flex flex-col gap-6 animate-pulse">
                <div className="aspect-[4/5] bg-[#f9f7f4] rounded-[2rem] border border-primary/5" />
                <div className="px-2 space-y-3">
                  <div className="h-2 w-20 bg-primary/5 rounded-full" />
                  <div className="h-6 w-full bg-primary/5 rounded-lg" />
                  <div className="h-4 w-24 bg-primary/5 rounded-lg" />
                </div>
              </div>
            ))}
          </div>
        ) : sortedProducts.length === 0 ? (
          <motion.div
            initial={{ opacity: 0, scale: 0.95 }}
            animate={{ opacity: 1, scale: 1 }}
            className="text-center py-32 bg-[#f9f7f4]/40 rounded-[3rem] border border-dashed border-primary/10 max-w-xl mx-auto"
          >
            <SlidersHorizontal size={40} className="mx-auto text-primary/30 mb-6" />
            <p className="font-serif text-2xl text-foreground mb-3 italic">Awaiting Restoration</p>
            <p className="text-xs text-muted-foreground/80 uppercase tracking-widest leading-relaxed max-w-xs mx-auto mb-8">
              No matching masterpieces are currently available in this section of our collection.
            </p>
            <Button onClick={clearFilters} variant="outline" className="rounded-full px-8 py-5 border-primary/10 hover:border-primary/30 hover:bg-[#f9f7f4] transition-all">
              Return to Main Archive
            </Button>
          </motion.div>
        ) : (
          <motion.div 
            initial="hidden"
            animate="show"
            variants={{
              hidden: { opacity: 0 },
              show: {
                opacity: 1,
                transition: {
                  staggerChildren: 0.08
                }
              }
            }}
            className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-x-6 gap-y-16"
          >
            {sortedProducts.map((product: any, i: number) => (
              <ProductCard key={product.id} product={product} index={i} />
            ))}
          </motion.div>
        )}
      </div>

      <Footer />
    </div>
  );
}
