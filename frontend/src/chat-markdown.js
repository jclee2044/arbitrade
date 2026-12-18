import { h } from 'vue'
import { formatDay, formatEasternTimestamp, formatWallClock, inlineDate } from './display-time.js'

const inline = /\\(?<escaped>[\\`*_{}\[\]()#+.!-])|`(?<code>[^`\n]+)`|\[(?<label>[^\[\]\n]+)\]\((?<url>[^\s()]+)\)|\*\*(?<starBold>[^*\n]+)\*\*|(?<!\w)__(?<underBold>[^_\n]+)__(?!\w)|(?<!\w)\*(?!\s)(?<starItalic>[^*\n]+)\*|(?<!\w)_(?<underItalic>[^_\n]+)_(?!\w)/g
const listItem = /^ {0,3}(?:([-+*])|(\d{1,9})[.)])[ \t]+(.+)$/
const heading = /^ {0,3}#{1,6}[ \t]+(.+)$/

// Assistant tools return ISO dates, and older chart assessments use an explicit Eastern clock.
const dateInText = /https?:\/\/\S+|(?<![\w/=#%-])(\d{4}-\d{2}-\d{2})(?:T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:\d{2})| ([01]\d|2[0-3]):([0-5]\d) ET)?(?![\w/=-])/g
function displayDates(text, line, start) {
  return text.replace(dateInText, (original, day, hour, minute, offset) => {
    if (!day) return original
    const date = formatDay(day)
    if (date === '—') return original
    const label = hour ? date + ' at ' + formatWallClock(hour, minute) : formatEasternTimestamp(original)
    if (label === '—') return original
    const before = line.slice(0, start + offset).replace(/[\s*_`"“(]+$/, '')
    const result = before && !/[.!?]$/.test(before) ? inlineDate(label) : label
    const after = line.slice(start + offset + original.length)
    return result.endsWith('.') && /^[*_]*\./.test(after) ? result.slice(0, -1) : result
  })
}

function inlineContent(text) {
  const children = []
  let end = 0

  for (const match of text.matchAll(inline)) {
    const { escaped, code, label, url, starBold, underBold, starItalic, underItalic } = match.groups
    children.push(displayDates(text.slice(end, match.index), text, end))
    if (escaped) {
      children.push(escaped)
    } else if (code) {
      children.push(h('code', code))
    } else if (label) {
      children.push(/^https?:\/\//i.test(url)
        ? h('a', { href: url, target: '_blank', rel: 'noopener noreferrer' }, label)
        : match[0])
    } else if (starBold || underBold) {
      children.push(h('strong', displayDates(starBold || underBold, text, match.index + 2)))
    } else {
      children.push(h('em', displayDates(starItalic || underItalic, text, match.index + 1)))
    }
    end = match.index + match[0].length
  }

  children.push(displayDates(text.slice(end), text, end))
  return children
}

function listType(item) {
  return item?.[1] ? 'ul' : item ? 'ol' : null
}

export function renderChatMarkdown(text) {
  const lines = text.split(/\r\n?|\n/)
  const blocks = []
  let index = 0

  while (index < lines.length) {
    const line = lines[index++]
    if (!line.trim()) continue

    const item = line.match(listItem)
    const type = listType(item)
    if (type) {
      const items = [h('li', inlineContent(item[3]))]
      let next = lines[index]?.match(listItem)
      while (listType(next) === type) {
        items.push(h('li', inlineContent(next[3])))
        next = lines[++index]?.match(listItem)
      }
      blocks.push(h(type, type === 'ol' ? { start: Number(item[2]) } : null, items))
      continue
    }

    const title = line.match(heading)
    if (title) {
      blocks.push(h('p', { class: 'chat-markdown-heading' }, inlineContent(title[1])))
      continue
    }

    const paragraph = [line]
    while (lines[index]?.trim() && !listItem.test(lines[index]) && !heading.test(lines[index])) {
      paragraph.push(lines[index++])
    }
    blocks.push(h('p', inlineContent(paragraph.join('\n'))))
  }

  return blocks
}
