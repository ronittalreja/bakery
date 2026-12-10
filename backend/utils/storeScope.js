// Shared helper for resolving which store a request acts on.
// Store users are locked to their own store; super_admin/admin may act on
// behalf of another store by passing an explicit store id (query param or body).

const isAdminUser = (req) =>
  ['super_admin', 'admin'].includes(req.user?.mappedRole || req.user?.role);

/**
 * @param {object} req - express request (req.user, req.store_id populated by auth)
 * @param {*} providedStoreId - store id supplied by the client (query/body), if any
 * @returns {number|string|null} effective store id, or null when unresolved
 */
const resolveStoreId = (req, providedStoreId) => {
  const own = req.store_id || req.user?.store_id || null;
  if (isAdminUser(req)) {
    return providedStoreId || own;
  }
  return own;
};

module.exports = { isAdminUser, resolveStoreId };
