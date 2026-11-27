// The controller supplies account context and one request ID per explicit intent.
export function createOrderDraft() {
  return {
    side: 'buy', orderType: 'market', quantity: '1', limitPrice: '', stopPrice: '',
    stopLossMode: 'none', stopLoss: '', takeProfitEnabled: false, takeProfit: '',
    trailingMode: 'dollars', trailingDistance: '',
  }
}

export function orderFields(draft, action = draft.side) {
  const entry = action === 'buy' || action === 'sell'
  const protection = action === 'buy' || action === 'protect'
  return {
    quantity: entry || action === 'protect',
    limit: entry && ['limit', 'stop_limit'].includes(draft.orderType),
    stop: entry && ['stop', 'stop_limit'].includes(draft.orderType),
    protection,
    fixedStop: protection && draft.stopLossMode === 'fixed',
    trailing: protection && draft.stopLossMode === 'trailing',
    takeProfit: protection && draft.takeProfitEnabled,
  }
}

function wholeShares(value) {
  const count = Number(value)
  if (!/^[1-9]\d*$/.test(String(value)) || !Number.isSafeInteger(count) || count > 2147483647) {
    throw new Error('Quantity must be a positive whole number, at most 2147483647.')
  }
  return count
}

function decimalPrice(value, label) {
  const input = String(value ?? '').trim()
  const error = () => new Error(`${label} must be positive, below one billion, with at most eight decimal places.`)
  // Preserve exact decimal text through JSON. Number rounds valid prices near the upper bound.
  if (input.length > 80) throw error()
  const match = /^\+?(\d*)(?:\.(\d*))?(?:[eE]([+-]?\d+))?$/.exec(input)
  if (!match) throw error()
  const fraction = match[2] || ''
  const digits = (match[1] + fraction).replace(/^0+/, '')
  if (!digits) throw error()
  const significant = digits.replace(/0+$/, '')
  const shift = Number(match[3] || 0) - fraction.length + digits.length - significant.length
  const point = significant.length + shift
  if (shift < -8 || point > 9) throw error()
  if (point <= 0) return '0.' + '0'.repeat(-point) + significant
  if (point >= significant.length) return significant + '0'.repeat(shift)
  return significant.slice(0, point) + '.' + significant.slice(point)
}

// Compare validated canonical decimal strings in exact units of 10^-8 dollars (or percentage points).
function units(value) {
  const [whole, fraction = ''] = value.split('.')
  return BigInt(whole + fraction.padEnd(8, '0'))
}

function protectionConfig(draft, required) {
  const config = {}
  switch (draft.stopLossMode) {
    case 'none': break
    case 'fixed':
      config.stop_loss = decimalPrice(draft.stopLoss, 'Stop-loss')
      break
    case 'trailing':
      if (!['dollars', 'percent'].includes(draft.trailingMode)) throw new Error('Choose dollars or percent.')
      config.trailing_mode = draft.trailingMode
      config.trailing_distance = decimalPrice(draft.trailingDistance, 'Trailing distance')
      if (config.trailing_mode === 'percent' && units(config.trailing_distance) >= units('100')) {
        throw new Error('Trailing percentage must be greater than zero and below 100.')
      }
      break
    default:
      throw new Error('Choose a fixed stop-loss, a trailing stop, or no stop.')
  }
  if (draft.takeProfitEnabled) config.take_profit = decimalPrice(draft.takeProfit, 'Take-profit')
  if (config.stop_loss && config.take_profit && units(config.stop_loss) >= units(config.take_profit)) {
    throw new Error('Fixed stop-loss must be below the paired take-profit.')
  }
  if (Object.keys(config).length) return config
  if (required) throw new Error('Choose a stop-loss, take-profit or trailing stop to protect this position.')
  return null
}

function requestContext(accountId, requestId) {
  if (typeof accountId !== 'string' || !accountId.trim()) throw new Error('Select a paper account.')
  if (typeof requestId !== 'string' || !requestId.trim() || requestId.length > 128) {
    throw new Error('A stable request ID of 1 to 128 characters is required.')
  }
  return { account_id: accountId, request_id: requestId }
}

function requireAdvanced(protocolVersion) {
  if (!Number.isInteger(protocolVersion) || protocolVersion < 2) {
    throw new Error('This paper backend needs an update for advanced orders and protection.')
  }
}

export function buildOrderRequest(draft, { accountId, symbol, requestId, protocolVersion = 1, action = draft.side }) {
  const ticker = String(symbol ?? '').trim().toUpperCase()
  if (!/^[A-Z][A-Z0-9-]{0,15}$/.test(ticker)) throw new Error('Enter a valid U.S. stock ticker.')
  const request = { ...requestContext(accountId, requestId), action, symbol: ticker, quantity: null }
  if (['close', 'hold', 'wait'].includes(action)) return request
  if (!['buy', 'sell', 'protect'].includes(action)) throw new Error('Choose a supported paper action.')
  request.quantity = wholeShares(draft.quantity)
  const hasProtection = draft.stopLossMode !== 'none' || draft.takeProfitEnabled
  if (action === 'sell' && hasProtection) {
    throw new Error('Protection applies to buys or existing positions. Clear it before submitting a sell.')
  }
  if (action === 'protect' || hasProtection || draft.orderType !== 'market') requireAdvanced(protocolVersion)
  if (action !== 'protect') {
    if (!['market', 'limit', 'stop', 'stop_limit'].includes(draft.orderType)) throw new Error('Choose an order type.')
    if (draft.orderType !== 'market') request.order_type = draft.orderType
    const fields = orderFields(draft, action)
    if (fields.limit) request.limit_price = decimalPrice(draft.limitPrice, 'Limit price')
    if (fields.stop) request.stop_price = decimalPrice(draft.stopPrice, 'Stop price')
  }
  if (action === 'protect' || hasProtection) request.protection = protectionConfig(draft, action === 'protect')
  return request
}

export function buildCancelRequest({ accountId, orderId, requestId, protocolVersion = 1 }) {
  requireAdvanced(protocolVersion)
  if (!Number.isSafeInteger(orderId) || orderId < 1) throw new Error('Select a pending order to cancel.')
  return requestContext(accountId, requestId)
}
