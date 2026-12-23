# Scaling Plan: 70+ Users/Stores Architecture

## Current State
- Multi-tenancy implemented using `store_id` filtering
- Events are global (shared across all stores)
- Each store has isolated data by `store_id`
- Tomorrow AI tables have `store_id` columns with indexes

## Architecture for 70+ Stores

### 1. Database Performance

#### Indexes (Already in place)
- `store_id` indexes on all multi-tenant tables
- Composite indexes: `(sale_date, ml_group_id, store_id)`, `(event_name, year, store_id)`

#### Query Optimization
- All queries MUST include `store_id` filter (already implemented)
- Use `EXPLAIN` to verify index usage
- Avoid `SELECT *` - select only needed columns

#### Partitioning (Future consideration)
- Partition `tomorrow_ai_daily_sales` by `store_id` when data grows > 10M rows
- Partition `invoices` and `credit_notes` by year for historical data

#### Connection Pooling
- Current: Single connection per request
- Recommended: Connection pool with 10-20 connections
- Configure in `database.js`:
```javascript
const pool = mysql.createPool({
  host: config.host,
  user: config.user,
  password: config.password,
  database: config.database,
  port: config.port,
  waitForConnections: true,
  connectionLimit: 20,
  queueLimit: 0
});
```

### 2. Developer Dashboard Features

#### Store Management
- **Super Admin View**: List all 70+ stores with metrics
- **Store Selector**: Switch between stores for testing
- **Store Health Dashboard**: 
  - Last sync status per store
  - Data completeness check
  - Active users count
  - Recent activity

#### Cross-Store Analytics (Optional)
- Aggregate sales across all stores
- Compare store performance
- Identify top/bottom performing stores
- Regional analysis (if stores grouped by region)

#### Store-Level Isolation (Default)
- All data views filtered by `store_id`
- Users see only their store's data
- No cross-store data leakage

### 3. Data Management Strategy

#### Global vs Per-Store Data

**Global (Shared across all stores):**
- Events (festivals, holidays) - ✓ Already implemented
- Product categories (optional)
- ML model definitions (optional)

**Per-Store (Isolated):**
- Products and inventory
- Sales data (invoices, credit notes)
- Stock batches
- Returns
- Expenses
- Tomorrow AI daily sales
- Tomorrow AI predictions

**Hybrid (Shared structure, store-specific data):**
- Product master: Global ML groups, per-store product mappings
- ML groups: Global definitions, per-store training data

#### Data Seeding for New Stores
- Copy product catalog from template store
- Copy ML group mappings
- Initialize empty sales/prediction tables
- Auto-sync historical data on first login

### 4. API Performance

#### Pagination
- All list endpoints MUST have pagination
- Default: 20 items per page
- Max: 100 items per page
- Implement cursor-based pagination for large datasets

#### Caching Strategy
- Cache product catalog (per store) - TTL: 1 hour
- Cache events (global) - TTL: 24 hours
- Cache ML group mappings - TTL: 1 hour
- Use Redis for distributed caching

#### Rate Limiting
- Per-store rate limiting: 100 requests/minute
- Per-user rate limiting: 50 requests/minute
- Implement in middleware using Redis

#### Query Optimization Examples
```javascript
// BAD - Full table scan
SELECT * FROM tomorrow_ai_daily_sales WHERE sale_date > '2024-01-01';

// GOOD - Uses index
SELECT sale_date, ml_group_id, actual_sales 
FROM tomorrow_ai_daily_sales 
WHERE sale_date > '2024-01-01' AND store_id = ?
ORDER BY sale_date DESC 
LIMIT 20;
```

### 5. User Management & RBAC

#### Roles
- **Super Admin**: Access all stores, global settings
- **Regional Manager**: Access assigned stores (grouped by region)
- **Store Manager**: Access only their store
- **Staff**: Limited access to their store

#### Store Assignment
- `users.store_id` field links user to store
- `stores.area_manager_id` for regional management
- `stores.regional_manager_id` for regional management

#### Access Control
- Middleware to verify store access
- Super admin bypasses `store_id` check
- Regional managers check against assigned stores

### 6. Monitoring & Alerting

#### Health Checks
- Database connection pool status
- Query response times
- Error rates per store
- Sync job status per store

#### Alerts
- Store with no data sync > 7 days
- Query response time > 5s
- Database connection pool exhaustion
- High error rate (> 5%)

### 7. Implementation Priority

#### Phase 1: Immediate (Current deployment)
- ✓ Multi-tenancy with `store_id` filtering
- ✓ Global events
- ✓ Basic RBAC

#### Phase 2: Short-term (Next sprint)
- Developer dashboard with store list
- Store health monitoring
- Pagination on all endpoints
- Connection pooling

#### Phase 3: Medium-term (Next quarter)
- Redis caching
- Rate limiting
- Cross-store analytics (optional)
- Regional management

#### Phase 4: Long-term (As needed)
- Database partitioning
- Read replicas for reporting
- Separate analytics database
- ML model per-store training

### 8. Testing Strategy

#### Load Testing
- Simulate 70 concurrent users
- Test with 1M+ rows per store
- Verify query performance < 500ms

#### Data Isolation Testing
- Verify no cross-store data leakage
- Test all controller functions with different `store_id`
- Verify RBAC enforcement

#### Scalability Testing
- Test with 100+ stores
- Monitor database performance
- Identify bottlenecks

### 9. Estimated Capacity

#### With Current Architecture
- **Stores**: 70-100 stores
- **Users**: 5-10 users per store = 350-1000 users
- **Daily Sales**: ~1M rows/year per store = 70M rows/year total
- **Database Size**: ~50-100GB with 3 years of data

#### With Optimizations
- **Stores**: 200-500 stores
- **Users**: 2000-5000 users
- **Daily Sales**: ~500M rows/year total
- **Database Size**: ~500GB-1TB with partitioning

### 10. Next Steps

1. **Deploy current multi-tenancy changes** (pending)
2. **Test with R3399 and R3309** (pending)
3. **Implement connection pooling**
4. **Add pagination to all endpoints**
5. **Build developer dashboard store list**
6. **Add store health monitoring**
7. **Implement caching layer**
8. **Add rate limiting**
