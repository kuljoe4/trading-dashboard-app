/**
 * Pure pagination helper: clamps current page to [1, totalPages] and slices items.
 */
export const paginateItems = (items, page = 1, pageSize = 20) => {
  const list = Array.isArray(items) ? items : [];
  const size = Math.max(1, Number(pageSize) || 20);
  const totalItems = list.length;
  const totalPages = Math.max(1, Math.ceil(totalItems / size));
  const rawPage = Math.floor(Number(page) || 1);
  const safePage = Math.min(Math.max(1, rawPage), totalPages);
  const startIndex = totalItems === 0 ? 0 : (safePage - 1) * size;
  const endIndex = Math.min(totalItems, startIndex + size);
  return {
    items: list.slice(startIndex, endIndex),
    page: safePage,
    pageSize: size,
    totalItems,
    totalPages,
    startItem: totalItems === 0 ? 0 : startIndex + 1,
    endItem: endIndex,
    hasPrev: safePage > 1,
    hasNext: safePage < totalPages,
  };
};
