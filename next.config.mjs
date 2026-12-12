/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
  async redirects() {
    // Old demo routes, replaced by /analyze/[mint].
    return [
      { source: '/analysis', destination: '/', permanent: false },
      { source: '/report', destination: '/', permanent: false },
    ]
  },
}
export default nextConfig
