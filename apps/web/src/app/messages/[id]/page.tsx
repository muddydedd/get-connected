import { MessagesView } from '@/components/messages/MessagesView'

/**
 * `/messages/:id` (Phase 16, P16.01/P16.02; UI16; reference 18).
 * `id` is the DIRECT conversation's public ref.
 */
export default async function ConversationPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  return <MessagesView conversationRef={decodeURIComponent(id)} />
}
