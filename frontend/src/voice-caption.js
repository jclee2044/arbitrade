const priceCue = /\b(?:price|priced|trading|trades|traded|close[ds]?|opened|bid|ask|support|resistance|target|stop|entry|level|high|low|stock|shares)(?:\s+(?:price|is|was|at|of|near|around|above|below|to))*$/i
const quotePosition = /\b(?:at|around|near|above|below|under|over|roughly|approximately|about|it['’]s)\s*$/i

function formatPrices(text) {
  return text.replace(/(?<![\w$.,:/-])(\$?)(\d{1,3}(?:,\d{3})+|\d+)([-.])(\d{2})(?![\w%:/-]|[.,]\d)/g,
    (match, dollar, units, separator, cents, offset) => {
      const before = text.slice(0, offset).trimEnd()
      const after = text.slice(offset + match.length).trimStart()
      const price = '$' + units + '.' + cents
      if (dollar || /^(?:dollars?|per share|a share)\b/i.test(after)) return price
      if (/^(?:%|(?:percent|shares|points|days|weeks|months|years|times|million|billion)\b)/i.test(after)) return match
      if (separator === '-' && /^(?:19|20)\d\d$/.test(units) && +cents >= 1 && +cents <= 12) return match
      if (priceCue.test(before)) return price
      if (separator === '-' && ((!before && /^[.!?]?$/.test(after)) || (units.length >= 3 && quotePosition.test(before)))) return price
      return match
    })
}

const questionVerb = /^(?:am|is|are|was|were|do|does|did|have|has|had|would|should|could|will|can|might|may|must|shall|(?:is|are|was|were|do|does|did|have|has|had|would|should|could|wo|ca|must)n't)$/i
const pronoun = /^(?:i|you|he|she|we|they|it|this|that|these|those|there)$/i

function soundsLikeQuestion(sentence) {
  const words = sentence.replace(/^(?:(?:okay|ok|so|wait|but|and)[,\s]+)+/i, '').replaceAll('’', "'").match(/[\w']+/g) ?? []
  const [first, second] = words
  if (!first) return false
  if (/^(?:who|what|where|when|why|how)'(?:s|re|d)$/i.test(first)) return true
  if (/^(?:who|what|where|when|why|how|which|whose)$/i.test(first)) {
    if (!second || questionVerb.test(second) || /^(?:about|many|much|often|long|far)$/i.test(second)) return true
    // A noun can precede the verb in “Which stage is TTWO in?”.
    return /^(?:what|which|whose|how)$/i.test(first) && !pronoun.test(second) && words.slice(2, 6).some(word => questionVerb.test(word))
  }
  return questionVerb.test(first) && !!second && (
    pronoun.test(second) || /^(?:the|my|your|our|any)$/i.test(second) ||
    /^[A-Z]{2,5}$/.test(second) || /^(?:is|are|was|were|does)$/i.test(first))
}

// Only the displayed, completed user turn receives inferred punctuation.
export function formatVoiceCaption(text, speaker, complete = true) {
  const formatted = formatPrices(text)
  if (speaker !== 'You' || !complete) return formatted
  const end = formatted.trimEnd()
  if (!/[\p{L}\p{N}%]$/u.test(end)) return formatted
  const sentence = end.split(/(?<=[.!?])\s+/).at(-1).trimStart()
  return soundsLikeQuestion(sentence) ? end + '?' + formatted.slice(end.length) : formatted
}
