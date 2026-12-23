import { notFound } from 'next/navigation'
import { DevGallery } from './DevGallery'

/**
 * Development-only component gallery (Phase 04, P04.05). The route is private
 * to development: a production build answers with the custom 404.
 */
export default function LabPage() {
  if (process.env.NODE_ENV === 'production') notFound()
  return <DevGallery />
}
