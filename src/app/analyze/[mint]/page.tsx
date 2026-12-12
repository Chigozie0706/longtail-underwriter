import type { Metadata } from 'next'
import { AnalyzeView } from '@/components/AnalyzeView'

type Props = { params: Promise<{ mint: string }> }

function safeDecode(value: string) {
  try {
    return decodeURIComponent(value)
  } catch {
    return value
  }
}

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const mint = safeDecode((await params).mint)
  return { title: `Analyze ${mint} · LongTail Underwriter` }
}

export default async function Page({ params }: Props) {
  const { mint } = await params
  return <AnalyzeView rawMint={safeDecode(mint)} />
}
