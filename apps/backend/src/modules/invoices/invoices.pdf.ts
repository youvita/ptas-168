import { createRequire } from 'node:module'
import { readFileSync } from 'node:fs'
import PDFDocument from 'pdfkit'
import QRCode from 'qrcode'
import type { InvoiceDto } from '../../utils/adapters.js'

/**
 * Render an invoice as an A5 PDF — the file the bot posts into the room's
 * Telegram group. Mirrors the on-screen invoice (apps/frontend
 * InvoiceDetail): business header, details, line items, totals, the
 * KHQR payment code (only while the invoice is payable and the QR is
 * configured in Invoice Setup) and the footer note.
 *
 * Text is drawn in two fonts: Helvetica for Latin and Noto Sans Khmer for
 * Khmer runs (tenant names, the ៛ sign). The standard PDF fonts have no
 * Khmer glyphs, and the Khmer font subset has no Latin ones.
 */

const require = createRequire(import.meta.url)

function loadFont(file: string): Buffer {
  return readFileSync(require.resolve(`@fontsource/noto-sans-khmer/files/${file}`))
}

// Loaded lazily (first render) and cached for the process lifetime.
let khmerFonts: { regular: Buffer; bold: Buffer } | null = null
function getKhmerFonts(): { regular: Buffer; bold: Buffer } {
  if (!khmerFonts) {
    khmerFonts = {
      regular: loadFont('noto-sans-khmer-khmer-400-normal.woff'),
      bold: loadFont('noto-sans-khmer-khmer-700-normal.woff'),
    }
  }
  return khmerFonts
}

// ── Palette (matches the app's tokens) ────────────────────────────────────
const C = {
  ink: '#0e0f0c',
  muted: '#454745',
  faint: '#868685',
  line: '#dde0db',
  panel: '#f3f5f1',
  green: '#1F6F4E',
  greenBg: '#E8F6EF',
  amber: '#8A6408',
  amberBg: '#FFF3DF',
  red: '#c13515',
  redBg: '#fdecea',
  khqr: '#E21B23',
  white: '#ffffff',
}

// ── Formatting ────────────────────────────────────────────────────────────
function fmtDate(s: string | null | undefined): string {
  if (!s) return ''
  return new Date(s).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })
}
function fmtUSD(n: number): string {
  return `$${(n ?? 0).toFixed(2)}`
}
function fmtKHR(usd: number, rate: number): string {
  return `${Math.round(usd * (rate || 4000)).toLocaleString('en-US')} ៛`
}
function fmtNum(n: number | null | undefined): string {
  const v = n ?? 0
  return Number.isInteger(v) ? String(v) : v.toFixed(2)
}

// ── Mixed-script text ─────────────────────────────────────────────────────
type Doc = PDFKit.PDFDocument
const KHMER = /[ក-៿᧠-᧿]/

interface Run { text: string; khmer: boolean }

function splitRuns(text: string): Run[] {
  const runs: Run[] = []
  for (const ch of text) {
    const khmer = KHMER.test(ch)
    // Whitespace stays with the current run so Khmer phrases separated by
    // spaces are shaped as one run. Punctuation is drawn in the Latin font
    // (the Khmer subset has no glyphs for it).
    const neutral = /\s/.test(ch)
    const last = runs[runs.length - 1]
    if (last && (last.khmer === khmer || neutral)) last.text += ch
    else runs.push({ text: ch, khmer })
  }
  return runs
}

interface TextStyle { size: number; bold?: boolean; color?: string }

function useFont(doc: Doc, khmer: boolean, style: TextStyle): void {
  const face = khmer
    ? (style.bold ? 'km-bold' : 'km')
    : (style.bold ? 'Helvetica-Bold' : 'Helvetica')
  doc.font(face).fontSize(style.size)
}

function measure(doc: Doc, text: string, style: TextStyle): number {
  let w = 0
  for (const r of splitRuns(text)) {
    useFont(doc, r.khmer, style)
    w += doc.widthOfString(r.text)
  }
  return w
}

/** Trim `text` with an ellipsis until it fits `maxWidth`. */
function fit(doc: Doc, text: string, style: TextStyle, maxWidth: number): string {
  if (measure(doc, text, style) <= maxWidth) return text
  const chars = graphemes(text)
  while (chars.length > 1 && measure(doc, chars.join('') + '…', style) > maxWidth) chars.pop()
  return chars.join('') + '…'
}

function graphemes(text: string): string[] {
  return [...new Intl.Segmenter('km', { granularity: 'grapheme' }).segment(text)].map(s => s.segment)
}

/** Draw one line of mixed-script text. `x` is the left, right or centre edge per `align`. */
function line(
  doc: Doc,
  text: string,
  x: number,
  y: number,
  style: TextStyle,
  opts: { align?: 'left' | 'right' | 'center'; maxWidth?: number } = {},
): void {
  const str = opts.maxWidth ? fit(doc, text, style, opts.maxWidth) : text
  const w = measure(doc, str, style)
  let cx = opts.align === 'right' ? x - w : opts.align === 'center' ? x - w / 2 : x
  doc.fillColor(style.color ?? C.ink)
  // Helvetica and Noto Sans Khmer have very different ascenders, so
  // top-aligned runs would sit at different heights. Put every run on a
  // shared alphabetic baseline instead (`y` stays the visual top).
  const baseline = y + style.size * 0.8
  for (const r of splitRuns(str)) {
    useFont(doc, r.khmer, style)
    doc.text(r.text, cx, baseline, { lineBreak: false, baseline: 'alphabetic' })
    cx += doc.widthOfString(r.text)
  }
}

/** Word-wrap mixed-script text into lines no wider than `maxWidth`. */
function wrap(doc: Doc, text: string, style: TextStyle, maxWidth: number): string[] {
  const out: string[] = []
  for (const para of text.split(/\r?\n/)) {
    let cur = ''
    for (const word of para.split(/(\s+)/)) {
      const next = cur + word
      if (measure(doc, next, style) <= maxWidth) { cur = next; continue }
      if (cur.trim()) out.push(cur.trimEnd())
      cur = word.trimStart()
      // A single word (common for Khmer, which has no spaces) wider than
      // the line: break it at grapheme boundaries.
      while (measure(doc, cur, style) > maxWidth) {
        const g = graphemes(cur)
        let head = ''
        while (g.length && measure(doc, head + g[0], style) <= maxWidth) head += g.shift()
        if (!head) head = g.shift() ?? ''
        out.push(head)
        cur = g.join('')
      }
    }
    out.push(cur.trimEnd())
  }
  return out
}

// ── QR ────────────────────────────────────────────────────────────────────
/** Draw `payload` as a vector QR code (crisp at any zoom, tiny file). */
function drawQR(
  doc: Doc,
  payload: string,
  x: number,
  y: number,
  size: number,
  opts: { ecLevel?: 'M' | 'H'; quiet?: number } = {},
): void {
  const qr = QRCode.create(payload, { errorCorrectionLevel: opts.ecLevel ?? 'M' })
  const n = qr.modules.size
  const quiet = opts.quiet ?? 2
  const cell = size / (n + quiet * 2)
  doc.rect(x, y, size, size).fill(C.white)
  for (let r = 0; r < n; r++) {
    for (let c = 0; c < n; c++) {
      if (qr.modules.get(r, c)) {
        doc.rect(x + (c + quiet) * cell, y + (r + quiet) * cell, cell + 0.05, cell + 0.05)
      }
    }
  }
  doc.fill(C.ink)
}

interface KhqrInfo { merchant: string; currency: 'USD' | 'KHR' }

/**
 * Read merchant name (tag 59) and currency (tag 53: 840 = USD, 116 = KHR)
 * out of a Bakong KHQR (EMVCo TLV). Null when the payload isn't a KHQR.
 */
function parseKhqr(payload: string): KhqrInfo | null {
  if (!payload.startsWith('00')) return null
  const tags: Record<string, string> = {}
  let i = 0
  while (i + 4 <= payload.length) {
    const tag = payload.slice(i, i + 2)
    const len = parseInt(payload.slice(i + 2, i + 4), 10)
    if (Number.isNaN(len) || i + 4 + len > payload.length) break
    tags[tag] = payload.slice(i + 4, i + 4 + len)
    i += 4 + len
  }
  if (tags['58'] !== 'KH') return null
  return {
    merchant: (tags['59'] || '').trim(),
    currency: tags['53'] === '116' ? 'KHR' : 'USD',
  }
}

/**
 * Draw the KHQR card per the Bakong (NBC) KHQR layout, scaled from its
 * 300 × 450 reference (2:3): red header with the white KHQR mark and a
 * folded-corner triangle under its right end; merchant name and amount
 * left-aligned; a dashed divider; the QR filling the lower part with the
 * currency symbol ($ / ៛) in a black disc at its centre.
 * Returns the card height.
 */
function drawKhqrCard(
  doc: Doc,
  x: number,
  y: number,
  width: number,
  info: KhqrInfo,
  amountText: string,
  payload: string,
): number {
  const k = width / 300               // reference px → points
  const h = 450 * k
  const r = 12 * k
  const headerH = 60 * k
  const fold = 30 * k
  const padX = 32 * k

  // Soft drop shadow, then the white card.
  doc.save()
  doc.roundedRect(x + 1.5 * k, y + 3 * k, width, h, r).fillOpacity(0.08).fill('#000000')
  doc.restore()
  doc.roundedRect(x, y, width, h, r).fill(C.white)

  // Red header — clipped to the card's rounded top corners.
  doc.save()
  doc.roundedRect(x, y, width, h, r).clip()
  doc.rect(x, y, width, headerH).fill(C.khqr)
  // Folded corner: right-angled triangle hanging below the header's right end.
  doc.polygon([x + width - fold, y + headerH], [x + width, y + headerH], [x + width, y + headerH + fold]).fill(C.khqr)
  doc.restore()

  // KHQR mark — white, centred in the header.
  const markSize = 22 * k
  doc.font('Helvetica-Bold').fontSize(markSize)
  const spacing = 2.5 * k
  const markW = doc.widthOfString('KHQR', { characterSpacing: spacing }) - spacing
  doc.fillColor(C.white).text('KHQR', x + (width - markW) / 2, y + (headerH - markSize * 0.72) / 2 + markSize * 0.72,
    { lineBreak: false, characterSpacing: spacing, baseline: 'alphabetic' })

  // Merchant name + amount, left-aligned under the header.
  const nameSize = 15 * k
  line(doc, info.merchant || 'KHQR', x + padX, y + headerH + 22 * k, { size: nameSize }, { maxWidth: width - padX - fold - 8 * k })
  const amtSize = 21 * k
  const amtY = y + headerH + 52 * k
  line(doc, amountText, x + padX, amtY, { size: amtSize, bold: true })
  const amtW = measure(doc, amountText, { size: amtSize, bold: true })
  line(doc, info.currency, x + padX + amtW + 5 * k, amtY + (amtSize - 12 * k) * 0.8, { size: 12 * k, color: C.muted })

  // Dashed divider across the full card width.
  const divY = y + 150 * k
  doc.moveTo(x, divY).lineTo(x + width, divY).lineWidth(0.75 * k).dash(4 * k, { space: 3 * k }).strokeColor('#a7a9a6').stroke().undash()

  // QR (error-correction H, so the centre disc can cover modules safely).
  const qrSize = 242 * k
  const qrX = x + (width - qrSize) / 2
  const qrY = divY + (h - 150 * k - qrSize) / 2
  drawQR(doc, payload, qrX, qrY, qrSize, { ecLevel: 'H', quiet: 0 })

  // Centre currency disc: white ring, black fill, white $ or ៛.
  const cxm = qrX + qrSize / 2
  const cym = qrY + qrSize / 2
  const discR = 18 * k
  doc.circle(cxm, cym, discR + 3 * k).fill(C.white)
  doc.circle(cxm, cym, discR).fill(C.ink)
  // The riel sign is a small, low-set glyph in Noto Sans Khmer, so it
  // gets a larger size and a lower offset to sit centred like the $.
  if (info.currency === 'KHR') {
    const s = 34 * k
    line(doc, '៛', cxm, cym - s * 0.62, { size: s, bold: true, color: C.white }, { align: 'center' })
  } else {
    const s = 20 * k
    line(doc, '$', cxm, cym - s * 0.47, { size: s, bold: true, color: C.white }, { align: 'center' })
  }

  return h
}

// ── Layout ────────────────────────────────────────────────────────────────
const PAGE_W = 420  // A5 width, points
const MIN_H = 595   // A5 height — shorter invoices still get a full A5 page
const M = 28        // page margin
const W = PAGE_W - M * 2

function statusStyle(status: string): { label: string; fg: string; bg: string } {
  switch (status) {
    case 'paid':      return { label: 'PAID',      fg: C.green, bg: C.greenBg }
    case 'overdue':   return { label: 'OVERDUE',   fg: C.red,   bg: C.redBg }
    case 'cancelled': return { label: 'CANCELLED', fg: C.muted, bg: C.panel }
    default:          return { label: 'UNPAID',    fg: C.amber, bg: C.amberBg }
  }
}

export function invoicePdfFilename(inv: InvoiceDto): string {
  const base = (inv.invoiceNumber || inv.id).replace(/[^A-Za-z0-9._-]+/g, '-')
  return `${inv.status === 'paid' ? 'Receipt' : 'Invoice'}-${base}.pdf`
}

export async function renderInvoicePdf(
  inv: InvoiceDto,
  settings: Record<string, string>,
): Promise<Buffer> {
  const headerEnabled = settings.INVOICE_HEADER_ENABLED !== 'false'
  const footerEnabled = settings.INVOICE_FOOTER_ENABLED !== 'false'
  const qrEnabled = settings.INVOICE_QR_ENABLED === 'true'
  const qrString = (settings.INVOICE_QR_STRING || '').trim()
  const bizName = settings.INVOICE_BIZ_NAME || ''
  const bizPhone = settings.INVOICE_BIZ_PHONE || ''
  const tinNo = settings.INVOICE_TIN_NO || ''
  const address = settings.INVOICE_ADDRESS || ''
  const footerNote = settings.INVOICE_FOOTER_NOTE || ''

  const isPaid = inv.status === 'paid'
  const payable = inv.status === 'progress' || inv.status === 'overdue'
  const showQR = payable && qrEnabled && qrString.length > 0
  const rate = inv.exchangeRate || 4000

  const meta = {
    Title: `${isPaid ? 'Receipt' : 'Invoice'} ${inv.invoiceNumber}`,
    Author: bizName || 'PTAS168',
    Subject: `${inv.roomName} · ${fmtDate(inv.billPeriodStart)} – ${fmtDate(inv.billPeriodEnd)}`,
  }
  const fonts = getKhmerFonts()

  // The page is sized to its content (like a receipt) so the QR and footer
  // never spill onto a second page: lay out once on a tall scratch page to
  // learn the height, then draw for real on a page of exactly that height.
  const draw = (doc: Doc): number => {
    let y = M

    // 1. Header: business on the left, document title + status on the right.
    const st = statusStyle(inv.status)
    const title = isPaid ? 'RECEIPT' : 'INVOICE'
    line(doc, title, M + W, y, { size: 16, bold: true }, { align: 'right' })
    const pillW = measure(doc, st.label, { size: 7.5, bold: true }) + 14
    doc.roundedRect(M + W - pillW, y + 22, pillW, 14, 7).fill(st.bg)
    line(doc, st.label, M + W - pillW / 2, y + 25.5, { size: 7.5, bold: true, color: st.fg }, { align: 'center' })

    const leftW = W - 130
    let hy = y
    if (headerEnabled && bizName) {
      line(doc, bizName, M, hy, { size: 13, bold: true }, { maxWidth: leftW }); hy += 18
      const contact = [bizPhone, tinNo ? `TIN ${tinNo}` : ''].filter(Boolean).join('  ·  ')
      if (contact) { line(doc, contact, M, hy, { size: 8, color: C.muted }, { maxWidth: leftW }); hy += 12 }
      if (address) {
        for (const l of wrap(doc, address, { size: 8 }, leftW).slice(0, 3)) {
          line(doc, l, M, hy, { size: 8, color: C.muted }); hy += 11
        }
      }
    }
    y = Math.max(hy, y + 40) + 8
    doc.moveTo(M, y).lineTo(M + W, y).lineWidth(1).strokeColor(C.ink).stroke()
    y += 12

    // 2. Details grid — two columns.
    const roomFull = [inv.roomName, inv.buildingName, inv.floorName].filter(Boolean).join(' · ')
    const details: Array<[string, string]> = [
      ['Invoice No.', inv.invoiceNumber || inv.id],
      ['Issued', fmtDate(inv.createdAt)],
      ['Tenant', inv.tenantName || '—'],
      ['Phone', inv.tenantPhone || '—'],
      ['Room', roomFull || '—'],
      ['Period', `${fmtDate(inv.billPeriodStart)} – ${fmtDate(inv.billPeriodEnd)}`],
    ]
    if (isPaid) {
      details.push(['Paid on', fmtDate(inv.paidAt)], ['Method', inv.paymentMethod || '—'])
    } else if (inv.status !== 'cancelled') {
      details.push(['Due date', fmtDate(inv.dueDate)])
    }
    const colW = W / 2
    for (let i = 0; i < details.length; i += 2) {
      for (let j = 0; j < 2 && i + j < details.length; j++) {
        const [label, value] = details[i + j]
        const x = M + j * colW
        line(doc, label.toUpperCase(), x, y, { size: 6.5, bold: true, color: C.faint })
        const valueStyle = { size: 9.5, bold: true, color: label === 'Due date' && inv.status === 'overdue' ? C.red : C.ink }
        line(doc, value, x, y + 9, valueStyle, { maxWidth: colW - 10 })
      }
      y += 28
    }
    y += 4

    // 3. Line items.
    doc.rect(M, y, W, 18).fill(C.panel)
    line(doc, 'DESCRIPTION', M + 8, y + 5.5, { size: 7, bold: true, color: C.muted })
    line(doc, 'AMOUNT (USD)', M + W - 8, y + 5.5, { size: 7, bold: true, color: C.muted }, { align: 'right' })
    y += 24

    for (const li of inv.lineItems) {
      let detail = ''
      if (li.lineItemType === 'WATER' || li.lineItemType === 'ELECTRICITY') {
        const unit = li.lineItemType === 'WATER' ? 'm³' : 'kWh'
        const usage = (li.currentReading ?? 0) - (li.previousReading ?? 0)
        // (Helvetica has no → glyph, so spell the readings out.)
        detail = `Old ${fmtNum(li.previousReading)} · New ${fmtNum(li.currentReading)} · ${fmtNum(usage)} ${unit} × $${fmtNum(li.unitPrice)}`
      } else if (li.lineItemType === 'RENT') {
        detail = inv.billDays >= inv.daysInMonth
          ? `${inv.billDays} days · full month`
          : `${inv.billDays}/${inv.daysInMonth} days · prorated`
      }
      line(doc, li.description, M + 8, y, { size: 9.5, bold: true }, { maxWidth: W - 100 })
      line(doc, fmtUSD(li.amount), M + W - 8, y, { size: 9.5, bold: true }, { align: 'right' })
      y += 13
      if (detail) { line(doc, detail, M + 8, y, { size: 7.5, color: C.muted }, { maxWidth: W - 100 }); y += 11 }
      y += 4
      doc.moveTo(M, y).lineTo(M + W, y).lineWidth(0.5).strokeColor(C.line).stroke()
      y += 7
    }

    // 4. Totals.
    const totalRow = (label: string, value: string) => {
      line(doc, label, M + 8, y, { size: 8.5, color: C.muted })
      line(doc, value, M + W - 8, y, { size: 8.5, color: C.ink }, { align: 'right' })
      y += 13
    }
    totalRow('Subtotal', fmtUSD(inv.subtotal))
    if (inv.securityDeposit > 0) totalRow('Security deposit', fmtUSD(inv.securityDeposit))
    totalRow('Exchange rate', `${rate.toLocaleString('en-US')} ៛ / $1`)
    y += 3
    doc.roundedRect(M, y, W, 38, 6).fill(C.ink)
    line(doc, isPaid ? 'TOTAL PAID' : 'TOTAL DUE', M + 12, y + 14, { size: 10, bold: true, color: C.white })
    line(doc, fmtUSD(inv.totalAmount), M + W - 12, y + 7, { size: 15, bold: true, color: C.white }, { align: 'right' })
    line(doc, fmtKHR(inv.totalAmount, rate), M + W - 12, y + 25, { size: 7.5, color: '#b9bbb6' }, { align: 'right' })
    y += 50

    // 5. KHQR payment block.
    if (showQR) {
      const info = parseKhqr(qrString)
      let cardH: number
      let payText = fmtUSD(inv.totalAmount)
      if (info) {
        // The card shows USD by default, whatever the QR's currency. For a
        // KHR QR the caption adds the riel amount the payer will key in.
        const amountText = inv.totalAmount.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
        payText = `${amountText} USD`
        if (info.currency === 'KHR') payText += ` (${Math.round(inv.totalAmount * rate).toLocaleString('en-US')} KHR)`
        const cardW = 186
        cardH = drawKhqrCard(doc, M + (W - cardW) / 2, y, cardW, { ...info, currency: 'USD' }, amountText, qrString)
      } else {
        // Not a KHQR (some other payment QR) — plain framed code.
        const qrSize = 150
        const cx = M + (W - qrSize) / 2
        doc.roundedRect(cx - 8, y, qrSize + 16, qrSize + 16, 10).lineWidth(0.75).strokeColor(C.line).stroke()
        drawQR(doc, qrString, cx, y + 8, qrSize)
        cardH = qrSize + 16
      }
      y += cardH + 12
      line(doc, `Scan with any KHQR banking app to pay ${payText}`, M + W / 2, y, { size: 9, bold: true }, { align: 'center' })
      y += 12
      if (inv.dueDate) {
        line(doc, `Please pay by ${fmtDate(inv.dueDate)}`, M + W / 2, y, { size: 8, color: C.muted }, { align: 'center' })
        y += 12
      }
      y += 6
    } else if (payable && inv.dueDate) {
      line(doc, `Please pay by ${fmtDate(inv.dueDate)}`, M + W / 2, y, { size: 8.5, color: C.muted }, { align: 'center' })
      y += 18
    } else if (isPaid) {
      line(doc, 'Thank you for your payment.', M + W / 2, y, { size: 9, bold: true, color: C.green }, { align: 'center' })
      y += 18
    }

    // 6. Footer note.
    if (footerEnabled && footerNote) {
      const lines = wrap(doc, footerNote, { size: 8 }, W - 20)
      for (const l of lines) {
        line(doc, l, M + W / 2, y, { size: 8, color: C.muted }, { align: 'center' }); y += 11
      }
    }
    return y + M
  }

  const scratch = new PDFDocument({ size: [PAGE_W, 5000], margin: M })
  scratch.registerFont('km', fonts.regular)
  scratch.registerFont('km-bold', fonts.bold)
  const height = Math.max(MIN_H, Math.ceil(draw(scratch)))
  scratch.end()

  const doc = new PDFDocument({ size: [PAGE_W, height], margin: M, info: meta })
  doc.registerFont('km', fonts.regular)
  doc.registerFont('km-bold', fonts.bold)
  const chunks: Buffer[] = []
  doc.on('data', (c: Buffer) => chunks.push(c))
  const done = new Promise<Buffer>((resolve, reject) => {
    doc.on('end', () => resolve(Buffer.concat(chunks)))
    doc.on('error', reject)
  })
  draw(doc)
  doc.end()
  return done
}
