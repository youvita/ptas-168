import { useEffect, useMemo, useState } from 'react'
import { QrCode } from 'lucide-react'
import { encodeQRToDataUrl } from '../../lib/qr'
import { parseKHQR } from '../../lib/khqr'
import { useT } from '../../lib/i18n'

/**
 * Render a saved QR payload string. A Bakong KHQR is shown as the standard
 * KHQR card (same layout as the invoice PDF the bot sends — see
 * apps/backend/src/modules/invoices/invoices.pdf.ts): red header with the
 * KHQR mark and a folded corner, merchant name + amount left-aligned, a
 * dashed divider, and the QR with the currency ($ / ៛) in a centre disc.
 * Any other payload renders as a plain framed QR.
 *
 * `size` is the card width; a KHQR card is 2:3, so its height is 1.5×.
 * Pass `amount` (USD) to show the amount to pay — always shown in USD, even
 * for a KHR QR. Without it, an amount embedded in the QR itself is shown,
 * if any, in the QR's currency. `rate` is kept for callers but unused.
 * `compact` is the small picker preview in Invoice Setup.
 */
interface InvoiceQRProps {
  value?: string | null
  size?: number
  compact?: boolean
  amount?: number | null
  rate?: number
}

const KHQR_RED = '#E21B23'

function formatAmount(n: number, currency: string): string {
  return currency === 'KHR'
    ? Math.round(n).toLocaleString('en-US')
    : n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
}

export default function InvoiceQR({ value, size = 220, compact = false, amount = null }: InvoiceQRProps) {
  const t = useT()
  const [qrSrc, setQrSrc] = useState('')

  const khqr = useMemo(() => parseKHQR(value), [value])
  // Reference card is 300 × 450; everything scales with k.
  const k = size / 300
  const qrPx = khqr ? Math.round(242 * k) : (compact ? Math.round(size * 0.7) : size)
  // The centre disc covers modules — error-correction H keeps it scannable.
  const ecLevel = khqr ? 'H' : 'M'

  useEffect(() => {
    let alive = true
    if (!value) { setQrSrc(''); return }
    encodeQRToDataUrl(value, { size: qrPx * 3, margin: khqr ? 0 : 1, errorCorrectionLevel: ecLevel })
      .then(url => { if (alive) setQrSrc(url || '') })
      .catch(() => { if (alive) setQrSrc('') })
    return () => { alive = false }
  }, [value, qrPx, ecLevel, khqr])

  if (!value) {
    return (
      <div
        style={{ width: size, height: size }}
        className="bg-[#e8ebe6] rounded-xl flex flex-col items-center justify-center gap-1 border border-dashed border-[#d1d3cf]"
      >
        <QrCode size={Math.round(size / 3)} className="text-[#868685]" strokeWidth={1.5} />
        <span className="text-[10px] text-[#868685]">{t('invoiceDetail.noQr')}</span>
      </div>
    )
  }

  if (khqr) {
    // The card shows USD by default: the invoice total in dollars, with a $
    // disc. Only an amount embedded in a KHR QR itself is shown in riel.
    const embedded = khqr.amount && Number(khqr.amount) > 0 ? Number(khqr.amount) : null
    const currency = amount == null && embedded != null && khqr.currency === 'KHR' ? 'KHR' : 'USD'
    const amountText = amount != null
      ? formatAmount(amount, 'USD')
      : (embedded != null ? formatAmount(embedded, currency) : '')

    const width   = size
    const height  = Math.round(450 * k)
    const radius  = Math.round(12 * k)
    const headerH = Math.round(60 * k)
    const fold    = Math.round(30 * k)
    const padX    = Math.round(32 * k)
    const divY    = Math.round(150 * k)
    // Keep text legible on the small picker preview.
    const nameFs  = Math.max(compact ? 9 : 10, 15 * k)
    const amtFs   = Math.max(compact ? 11 : 12, 21 * k)
    const curFs   = Math.max(8, 12 * k)
    const markFs  = Math.max(12, 22 * k)
    const discD   = Math.round(36 * k)
    const ringW   = Math.max(2, Math.round(3 * k))
    const qrTop   = divY + Math.round((height - divY - qrPx) / 2)

    return (
      <div
        className="relative bg-white overflow-hidden flex-shrink-0"
        style={{
          width,
          height,
          borderRadius: radius,
          boxShadow: '0 2px 8px rgba(0,0,0,0.10), 0 0 0 1px rgba(0,0,0,0.04)',
        }}
        aria-label={`KHQR ${khqr.merchantName}`}
      >
        {/* Red header with the white KHQR mark */}
        <div
          className="absolute inset-x-0 top-0 flex items-center justify-center"
          style={{ height: headerH, background: KHQR_RED }}
        >
          <span
            className="text-white font-extrabold leading-none"
            style={{ fontSize: markFs, letterSpacing: Math.max(1, 2.5 * k) }}
          >
            KHQR
          </span>
        </div>
        {/* Folded corner — right-angled triangle under the header's right end */}
        <div
          className="absolute right-0"
          style={{
            top: headerH,
            width: fold,
            height: fold,
            background: KHQR_RED,
            clipPath: 'polygon(0 0, 100% 0, 100% 100%)',
          }}
          aria-hidden
        />

        {/* Merchant name + amount, left-aligned */}
        <div
          className="absolute text-[#0e0f0c] truncate leading-tight"
          style={{ top: headerH + Math.round(20 * k), left: padX, right: fold + Math.round(8 * k), fontSize: nameFs }}
        >
          {khqr.merchantName || 'KHQR'}
        </div>
        {amountText && (
          <div
            className="absolute flex items-baseline gap-1 text-[#0e0f0c] whitespace-nowrap"
            style={{ top: headerH + Math.round(48 * k), left: padX }}
          >
            <span className="font-bold leading-none" style={{ fontSize: amtFs }}>{amountText}</span>
            <span className="text-[#454745] leading-none" style={{ fontSize: curFs }}>{currency}</span>
          </div>
        )}

        {/* Dashed divider across the full width */}
        <div
          className="absolute inset-x-0"
          style={{ top: divY, borderTop: `${Math.max(1, Math.round(1 * k))}px dashed #a7a9a6` }}
          aria-hidden
        />

        {/* QR with the currency disc at its centre */}
        <div
          className="absolute"
          style={{ top: qrTop, left: Math.round((width - qrPx) / 2), width: qrPx, height: qrPx }}
        >
          {qrSrc
            ? <img src={qrSrc} alt="KHQR" style={{ width: qrPx, height: qrPx }} className="block" />
            : <div style={{ width: qrPx, height: qrPx }} className="bg-[#e8ebe6] animate-pulse rounded" />}
          {qrSrc && (
            <div
              className="absolute rounded-full bg-[#0e0f0c] text-white flex items-center justify-center font-bold leading-none"
              style={{
                width: discD,
                height: discD,
                top: '50%',
                left: '50%',
                transform: 'translate(-50%, -50%)',
                boxShadow: `0 0 0 ${ringW}px #ffffff`,
                fontSize: Math.round(discD * (currency === 'KHR' ? 0.62 : 0.55)),
              }}
              aria-hidden
            >
              {currency === 'KHR' ? '៛' : '$'}
            </div>
          )}
        </div>
      </div>
    )
  }

  // Non-KHQR payload — plain framed QR (no merchant chrome)
  if (!qrSrc) {
    return (
      <div
        style={{ width: size, height: size }}
        className="bg-[#e8ebe6] rounded-xl border border-dashed border-[#d1d3cf] animate-pulse"
      />
    )
  }
  return (
    <img
      src={qrSrc}
      alt="QR"
      style={{ width: size, height: size }}
      className="object-contain rounded-xl border border-[#d1d3cf] bg-white p-1"
    />
  )
}
