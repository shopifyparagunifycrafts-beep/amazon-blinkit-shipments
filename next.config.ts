import type { NextConfig } from 'next';

const nextConfig: NextConfig = {
  // This is an authenticated, fully dynamic ERP: every page reads the session and the database at request time.
  // Cache Components would force a <Suspense> shell on every route for no benefit, so it stays off.
  cacheComponents: false,
  serverExternalPackages: ['postgres', 'xlsx', '@electric-sql/pglite'],
  experimental: { serverActions: { bodySizeLimit: '30mb' } }, // Excel workbooks are 1–3 MB; allow growth
  turbopack: {
    rules: { '*.css': { loaders: ['@tailwindcss/turbopack'], as: '*.css' } },
  },
};

export default nextConfig;
