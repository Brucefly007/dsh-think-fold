/**
 * Think Fold — Client half.
 *
 * Replaces the `assistant-step` Chat renderer with a variant that recognises
 * literal `<thinking>…</thinking>`-style tag blocks (the model sometimes
 * leaks its chain-of-thought into the text channel) and renders each block as
 * a collapsed disclosure. Normal Markdown, reasoning rows and images keep
 * their ordinary appearance.
 */
window.__ModuleLoader__.load({
  id: '@local/dsh-think-fold',
  factory(require) {
    const React = require('react')
    const primitives = require('@deepseek-ai/dsh-client-ui-primitives')
    const { DisclosureRow, IconThinkOutlineRegular, MarkdownText, TextShimmer } = primitives
    const h = React.createElement

    const NS = 'thinkFold'

    /** Tag names treated as foldable model scratch content. */
    const TAG_SOURCE = '(?:thinking|thoughts?|think|final[_-]summary(?:[_-]think)?|assessment)'

    /** Copy shown by MarkdownText for code blocks and footnotes. */
    function markdownLabels(t) {
      return {
        code: {
          copyLabel: t('copy'),
          copiedLabel: t('copied'),
          toolbarLabels: { codeLabel: t('codeBlock'), wrapLabel: t('wrap'), unwrapLabel: t('unwrap') },
        },
        footnotes: t('footnotes'),
      }
    }

    const EN = {
      think: 'Think',
      final_summary: 'Final summary',
      assessment: 'Assessment',
      summary: 'Summary',
      stopped: 'Stopped',
      copy: 'Copy',
      copied: 'Copied',
      codeBlock: 'Code block',
      wrap: 'Wrap lines',
      unwrap: 'Unwrap lines',
      footnotes: 'Footnotes',
    }

    const ZH = {
      think: '思考',
      final_summary: '最终总结',
      assessment: '评估',
      summary: '总结',
      stopped: '已停止',
      copy: '复制',
      copied: '已复制',
      codeBlock: '代码块',
      wrap: '自动换行',
      unwrap: '取消自动换行',
      footnotes: '脚注',
    }

    const CSS = `
.tf-root { display:flex; flex-direction:column; font-size:var(--dsh-content-font-size,14px); line-height:calc(24px + var(--dsh-content-font-delta,0px)); color:var(--dsw-alias-label-primary); }
.tf-body { --dsh-assistant-block-gap:16px; display:flex; flex-direction:column; gap:var(--dsh-assistant-block-gap); }
[data-chat-group-part="reasoning"] .tf-body { --dsh-assistant-block-gap:4px; }
.tf-fold { display:flex; flex-direction:column; }
.tf-fold:not([data-expanded]) { contain:size layout; height:calc(24px + var(--dsh-content-font-delta,0px)); }
.tf-row { overflow:hidden; }
.tf-fold[data-expanded] [data-open] [data-disclosure-header] { position:sticky; top:0; z-index:1; background:var(--dsw-alias-bg-base); }
.tf-leading { flex-shrink:0; }
.tf-title { font-weight:400; }
.tf-separator { flex:none; width:2px; height:2px; margin:0 8px; border-radius:1px; background:var(--dsw-alias-label-caption); }
.tf-summary { min-width:0; overflow:hidden; flex:1 1 auto; font-size:var(--dsh-content-font-size-secondary,13px); line-height:calc(20px + var(--dsh-content-font-delta-secondary,0px)); white-space:nowrap; }
.tf-summary-text { display:block; overflow:hidden; text-overflow:ellipsis; }
.tf-summary[data-streaming] { mask-image:linear-gradient(to right, black calc(100% - 48px), transparent); }
.tf-summary[data-streaming] .tf-summary-text { overflow:visible; text-overflow:clip; }
.tf-fold-body { padding:4px 0 4px calc(22px + var(--dsh-content-font-delta,0px)); min-width:0; }
.tf-stopped { align-self:flex-start; padding:0 6px; border-radius:var(--dsw-radius-sm); background:var(--dsw-alias-interactive-bg-hover); color:var(--dsw-alias-label-tertiary); font-size:11px; line-height:18px; }
.tf-images { display:flex; flex-wrap:wrap; gap:8px; }
.tf-image { max-width:100%; max-height:320px; border-radius:8px; }
    `.trim()

    function escapeRegExp(value) {
      return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    }

    function openingPattern() {
      return new RegExp(
        '(^|[\\r\\n])([\\t ]*)<\\s*(' + TAG_SOURCE + ')(?=[\\s>]|[A-Za-z0-9_])',
        'gi',
      )
    }

    function closePattern(tag) {
      return new RegExp('</\\s*' + escapeRegExp(tag) + '\\s*>', 'gi')
    }

    /** Byte ranges covered by fenced code blocks; tags there are examples, not model leakage. */
    function codeRanges(text) {
      const ranges = []
      const lines = text.split(/\n/)
      let offset = 0
      let open = null
      for (const line of lines) {
        const match = /^[ \t]{0,3}(`{3,}|~{3,})/.exec(line)
        if (match !== null) {
          if (open === null) {
            open = { marker: match[1][0], length: match[1].length, start: offset }
          } else if (match[1][0] === open.marker && match[1].length >= open.length) {
            ranges.push({ start: open.start, end: offset + line.length + 1 })
            open = null
          }
        }
        offset += line.length + 1
      }
      if (open !== null) ranges.push({ start: open.start, end: text.length })
      return ranges
    }

    function insideRange(ranges, index) {
      return ranges.find(range => index >= range.start && index < range.end)
    }

    /** Remove result wrappers but keep their bodies visible. */
    function stripResultTags(text) {
      const ranges = codeRanges(text)
      const pattern = /<\/?(analysis|summary)(?=[\s>])[^>]*>/gi
      let output = ''
      let position = 0
      let match
      while ((match = pattern.exec(text)) !== null) {
        if (insideRange(ranges, match.index) !== undefined) continue
        output += text.slice(position, match.index)
        position = match.index + match[0].length
      }
      return output + text.slice(position)
    }

    /**
     * Split one text block into normal text and tag-bound fragments while
     * carrying an open-tag state across the assistant message's text blocks.
     */
    function splitText(text, state) {
      const source = state.tag === null ? stripResultTags(text) : text
      const segments = []
      const ranges = codeRanges(source)
      let position = 0
      let openTag = state.tag

      const push = (kind, tag, value) => {
        if (value === '') return
        const previous = segments[segments.length - 1]
        if (previous !== undefined && previous.kind === kind && previous.tag === tag) {
          segments[segments.length - 1] = { kind, tag, text: previous.text + value }
          return
        }
        segments.push({ kind, tag, text: value })
      }

      while (position < source.length) {
        if (openTag !== null) {
          const close = closePattern(openTag)
          close.lastIndex = position
          const match = close.exec(source)
          if (match === null) {
            push('think', openTag, source.slice(position))
            return { segments, state: { tag: openTag } }
          }
          push('think', openTag, source.slice(position, match.index))
          position = match.index + match[0].length
          openTag = null
          continue
        }

        const protectedRange = insideRange(ranges, position)
        if (protectedRange !== undefined) {
          push('text', null, source.slice(position, protectedRange.end))
          position = protectedRange.end
          continue
        }

        const opening = openingPattern()
        opening.lastIndex = position
        let match = opening.exec(source)
        if (match === null) {
          push('text', null, source.slice(position))
          break
        }
        const skipped = insideRange(ranges, match.index)
        if (skipped !== undefined) {
          push('text', null, source.slice(position, skipped.end))
          position = skipped.end
          continue
        }

        const markupStart = match.index + match[1].length + match[2].length
        if (markupStart > position) push('text', null, source.slice(position, markupStart))
        openTag = match[3].toLowerCase()

        let contentStart = match.index + match[0].length
        if (source[contentStart] === '>') {
          contentStart += 1
        } else if (contentStart < source.length && /[\s]/.test(source[contentStart])) {
          const closeBracket = source.indexOf('>', contentStart)
          const newline = source.indexOf('\n', contentStart)
          if (closeBracket !== -1 && (newline === -1 || closeBracket < newline)) {
            contentStart = closeBracket + 1
          }
        }
        position = contentStart
      }

      return { segments, state: { tag: openTag } }
    }

    /** Build per-block render pieces with tag state shared across text blocks. */
    function buildPieces(blocks) {
      const pieces = []
      let state = { tag: null }
      for (const block of blocks) {
        if (block.kind === 'text') {
          const parsed = splitText(block.text, state)
          state = parsed.state
          pieces.push({ kind: 'segments', segments: parsed.segments })
        } else {
          pieces.push({ kind: 'block', block })
        }
      }
      // An unterminated tag must not swallow a real answer: leave that message untouched.
      if (state.tag !== null) {
        return blocks.map(block => block.kind === 'text'
          ? { kind: 'segments', segments: [{ kind: 'text', tag: null, text: block.text }] }
          : { kind: 'block', block })
      }
      return pieces
    }

    function firstLine(text) {
      const newline = text.indexOf('\n')
      return (newline === -1 ? text : text.slice(0, newline)).replaceAll('**', '').trim()
    }

    function labelFor(tag, t) {
      if (tag === 'think' || tag === 'thinking' || tag === 'thought' || tag === 'thoughts') return t('think')
      if (tag.indexOf('final') === 0) return t('final_summary')
      if (tag === 'assessment') return t('assessment')
      return t('summary')
    }

    /** One collapsed tag disclosure. */
    function Fold({ label, text, running, labels }) {
      const [open, setOpen] = React.useState(false)
      const summary = React.useMemo(() => firstLine(text), [text])
      const collapsed = summary === '' ? undefined : h(
        React.Fragment,
        null,
        h('span', { className: 'tf-separator', 'data-shimmer-decoration': true, 'aria-hidden': true }),
        h('span', { className: 'tf-summary', 'data-streaming': running || undefined },
          h('span', { className: 'tf-summary-text' }, h(TextShimmer, null, summary))),
      )
      return h('div', {
        className: 'tf-fold',
        'data-variant': 'think',
        'data-state': running ? 'running' : 'ok',
        'data-expanded': open || undefined,
      }, h(DisclosureRow, {
        rowClassName: 'tf-row',
        leadingClassName: 'tf-leading',
        titleClassName: 'tf-title',
        icon: h(IconThinkOutlineRegular, { size: 14 }),
        title: label,
        running,
        open,
        expandable: true,
        expandOnRowClick: true,
        onToggle: () => setOpen(value => !value),
        collapsedContent: collapsed,
      }, open ? h('div', { className: 'tf-fold-body' },
        h(MarkdownText, { text, variant: 'compact', labels })) : undefined))
    }

    /** Lazy image block used for assistant-generated images. */
    function MessageImage({ attachment, loadImage }) {
      const peek = loadImage !== undefined && typeof loadImage.peek === 'function'
        ? loadImage.peek(attachment)
        : undefined
      const [url, setUrl] = React.useState(peek)
      React.useEffect(() => {
        if (url !== undefined || loadImage === undefined) return undefined
        let alive = true
        loadImage(attachment).then(
          value => { if (alive) setUrl(value) },
          () => {},
        )
        return () => { alive = false }
      }, [attachment, loadImage, url])
      return url === undefined ? null : h('img', { className: 'tf-image', src: url, alt: '' })
    }

    /** Replacement assistant-step renderer. */
    function AssistantFoldView(props) {
      const { node, groupPart, loadImage, t } = props
      const tr = typeof t === 'function' ? t : key => key
      const data = node.data
      const blocks = data.blocks || []
      const streaming = data.status === 'running'
      const pieces = React.useMemo(() => buildPieces(blocks), [blocks])
      const labels = React.useMemo(() => markdownLabels(tr), [tr])
      const lastIndex = pieces.length - 1
      const rendered = []

      for (let index = 0; index < pieces.length; index++) {
        const piece = pieces[index]
        if (piece.kind === 'segments') {
          if (groupPart === 'reasoning') continue
          piece.segments.forEach((segment, segmentIndex) => {
            const key = 't' + index + '-' + segmentIndex
            if (segment.kind === 'think') {
              const text = segment.text.trim()
              if (text === '') return
              rendered.push(h(Fold, {
                key,
                label: labelFor(segment.tag, tr),
                text,
                running: streaming && index === lastIndex,
                labels,
              }))
            } else if (segment.text.trim() !== '') {
              rendered.push(h(MarkdownText, {
                key,
                text: segment.text,
                streaming,
                labels,
              }))
            }
          })
          continue
        }

        const block = piece.block
        if (block.kind === 'reasoning') {
          if (groupPart === 'response') continue
          const text = block.text.trim()
          if (text === '') continue
          rendered.push(h(Fold, {
            key: 'r' + index,
            label: tr('think'),
            text,
            running: streaming && index === lastIndex,
            labels,
          }))
        } else if (block.kind === 'image') {
          rendered.push(h('div', { key: 'i' + index, className: 'tf-images' },
            h(MessageImage, { attachment: block.attachment, loadImage })))
        }
      }

      if (data.status === 'interrupted') {
        rendered.push(h('span', { key: 'stopped', className: 'tf-stopped' }, tr('stopped')))
      }

      return h('div', {
        className: 'tf-root',
        'data-streaming': streaming || undefined,
        'data-text-interaction-source': data.status === 'settled' && data.finalNode?.messageId !== undefined ? '' : undefined,
      }, h('div', { className: 'tf-body' }, rendered))
    }

    return {
      inject: ['slots', 'locale'],
      apply(ctx) {
        ctx.effect(() => ctx.locale.register(NS, { en: EN, zh: ZH }))
        ctx.effect(() => {
          const tag = document.createElement('style')
          tag.dataset.plugin = '@local/dsh-think-fold'
          tag.textContent = CSS
          document.head.appendChild(tag)
          return () => { tag.remove() }
        })
        ctx.slots.inject('conversation.chat.node', () => ctx.slots.register({
          name: 'conversation.chat.node',
          key: 'assistant-step',
          priority: -100,
          locale: NS,
        }, AssistantFoldView))
      },
    }
  },
})
