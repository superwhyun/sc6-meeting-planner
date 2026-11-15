/** @type {import('next').NextConfig} */
const nextConfig = {
  distDir: process.env.MEETING_WORKFLOW_BUILD_DIR || ".next",
  typescript: {
    ignoreBuildErrors: true,
  },
  images: {
    unoptimized: true,
  },
}

export default nextConfig
