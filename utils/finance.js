export const parseRawNumber = (value) => {
  if (typeof value === 'number') return Number.isFinite(value) ? value : 0;
  if (value === null || value === undefined) return 0;
  const raw = String(value).trim();
  if (!raw) return 0;
  const cleaned = raw.replace(/[^\d,.-]/g, '');
  const sign = cleaned.includes('-') ? -1 : 1;
  const unsigned = cleaned.replace(/-/g, '');
  if (!unsigned) return 0;
  const lastDot = unsigned.lastIndexOf('.');
  const lastComma = unsigned.lastIndexOf(',');
  const lastSeparator = Math.max(lastDot, lastComma);
  let normalized = unsigned.replace(/[.,]/g, '');
  if (lastSeparator !== -1) {
    const integerPart = unsigned.slice(0, lastSeparator);
    const decimalPart = unsigned.slice(lastSeparator + 1);
    const mixed = lastDot !== -1 && lastComma !== -1;
    if (/^\d{1,2}$/.test(decimalPart) && (mixed || decimalPart.length < 3)) {
      normalized = `${integerPart.replace(/[.,]/g, '')}.${decimalPart}`;
    }
  }
  const parsed = Number(normalized);
  return Number.isFinite(parsed) ? parsed * sign : 0;
};

export const roundCLP = (value) => Math.round(parseRawNumber(value));

export const getLocalISODate = (date = new Date()) => {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
};

export const normalizeMovementDate = (value, fallback = getLocalISODate()) => {
  const raw = (value ?? '').toString().trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) return raw;
  const localMatch = raw.match(/^(\d{1,2})[/-](\d{1,2})[/-](\d{4})$/);
  if (!localMatch) return fallback;
  const [, day, month, year] = localMatch;
  return `${year}-${month.padStart(2, '0')}-${day.padStart(2, '0')}`;
};

export const normalizeText = (value) => (value ?? '')
  .toString()
  .normalize('NFD')
  .replace(/[\u0300-\u036f]/g, '')
  .replace(/\s+/g, ' ')
  .trim()
  .toLowerCase();

export const isFinancialType = (type, expected) => normalizeText(type) === normalizeText(expected);

export const calculateMyPart = (movement) => {
  const amount = parseRawNumber(movement.amount);
  if (isFinancialType(movement.type, 'Ingreso') || isFinancialType(movement.type, 'Deuda') || isFinancialType(movement.type, 'Préstamo')) return 0;
  if (movement.myPart !== undefined) return parseRawNumber(movement.myPart);
  return isFinancialType(movement.type, 'Compartido') ? amount / 2 : amount;
};

export const calculateDebtContribution = (movement) => {
  if (movement.karlaIsPaid ?? movement.isPaid) return 0;
  const amount = parseRawNumber(movement.amount);
  if (isFinancialType(movement.type, 'Compartido')) return amount / 2;
  if (isFinancialType(movement.type, 'Deuda') || isFinancialType(movement.type, 'Préstamo')) return amount;
  if (isFinancialType(movement.type, 'Yo debo')) return -amount;
  return 0;
};

export const calculateTotals = (movements) => movements.reduce((totals, movement) => {
  const amount = parseRawNumber(movement.amount);
  if (isFinancialType(movement.type, 'Ingreso')) totals.income += amount;
  else {
    totals.indiv += calculateMyPart(movement);
    if (isFinancialType(movement.type, 'Compartido')) totals.shared += amount;
  }
  const debtContribution = calculateDebtContribution(movement);
  if (debtContribution > 0) totals.receivable += debtContribution;
  if (debtContribution < 0) totals.payable += Math.abs(debtContribution);
  totals.debt = totals.receivable - totals.payable;
  return totals;
}, { income: 0, indiv: 0, shared: 0, debt: 0, receivable: 0, payable: 0 });

export const calculatePendingFixedDebt = (expenses) => expenses.reduce((total, expense) => {
  if (expense.isPaid) return total;
  if (isFinancialType(expense.type, 'Ingreso')) return total;
  if (isFinancialType(expense.type, 'Deuda') || isFinancialType(expense.type, 'Préstamo') || isFinancialType(expense.type, 'Yo debo')) return total;
  return total + parseRawNumber(expense.amount);
}, 0);

export const calculateRealLiquidity = ({ bankBalances, netReceivable, fixedDebt, creditCardDebt }) => (
  parseRawNumber(bankBalances)
  + parseRawNumber(netReceivable)
  - parseRawNumber(fixedDebt)
  - parseRawNumber(creditCardDebt)
);

export const applyKarlaPaymentToBalance = (balances, bank, signedDebt) => {
  if (!['itau', 'scotia'].includes(bank)) throw new Error('Selecciona la cuenta bancaria del pago.');
  return {
    ...balances,
    [bank]: roundCLP(parseRawNumber(balances[bank]) + parseRawNumber(signedDebt))
  };
};

export const getOpenFixedCreditCardContribution = (expense, monthKey) => (
  expense?.paidWithCreditCard
  && (expense.paidMonths || []).includes(monthKey)
  && !(expense.creditCardSettledMonths || []).includes(monthKey)
    ? parseRawNumber(expense.amount)
    : 0
);

export const applyFixedPaymentToBalances = (balances, expense, account, { reverse = false } = {}) => {
  const amount = parseRawNumber(expense.amount);
  if (account === 'tc') {
    return {
      ...balances,
      tc_deuda: Math.max(0, parseRawNumber(balances.tc_deuda) + (reverse ? -amount : amount))
    };
  }
  if (!['itau', 'scotia'].includes(account)) throw new Error('Selecciona la cuenta usada para pagar.');
  return {
    ...balances,
    [account]: parseRawNumber(balances[account]) + (reverse ? amount : -amount)
  };
};

export const calculateCardBatchSubtotal = (items = []) => Math.round(items.reduce((total, item) => (
  item.isExcluded ? total : total + parseRawNumber(item.amount)
), 0));

export const calculateCardReconciliation = (items, registeredDebt) => {
  const batchSubtotal = calculateCardBatchSubtotal(items);
  const cardDebt = Math.round(parseRawNumber(registeredDebt));
  const difference = cardDebt - batchSubtotal;
  return {
    batchSubtotal,
    cardDebt,
    difference,
    absoluteDifference: Math.abs(difference),
    isReconciled: difference === 0,
    direction: difference > 0 ? 'debt-higher' : difference < 0 ? 'batch-higher' : 'equal'
  };
};

export const calculateInstallmentStatus = (plan, targetMonthKey) => {
  const [year, month] = targetMonthKey.split('-').map(Number);
  const [startYear, startMonth] = plan.startMonth.split('-').map(Number);
  const installmentNumber = ((year - startYear) * 12) + (month - startMonth) + 1;
  const count = Math.max(1, parseInt(plan.installments, 10) || 1);
  const total = parseRawNumber(plan.totalAmount);
  const base = total > 0 ? Math.floor(total / count) : parseRawNumber(plan.monthlyAmount);
  const monthlyAmount = total > 0 && installmentNumber === count ? total - (base * (count - 1)) : base;
  return {
    installmentNumber,
    isActive: installmentNumber >= 1 && installmentNumber <= count,
    isFinished: installmentNumber > count,
    isPaid: (plan.paidMonths || []).includes(targetMonthKey),
    karlaIsPaid: (plan.karlaPaidMonths || []).includes(targetMonthKey),
    monthlyAmount,
    myPart: isFinancialType(plan.type, 'Compartido') ? monthlyAmount / 2 : (isFinancialType(plan.type, 'Ingreso') ? 0 : monthlyAmount)
  };
};

export const getOpenCreditCardContribution = (movement) => (
  movement?.paidWithCreditCard
    && movement.creditCardSettled !== true
    && !isFinancialType(movement.type, 'Ingreso')
    && !isFinancialType(movement.type, 'Yo debo')
    ? parseRawNumber(movement.amount)
    : 0
);

export const getMovementPaymentAccount = (movement) => (
  movement?.paymentAccount || (movement?.paidWithCreditCard ? 'tc' : '')
);

export const applyMovementPaymentToBalances = (balances, movement, { reverse = false } = {}) => {
  const account = getMovementPaymentAccount(movement);
  if (!account || isFinancialType(movement?.type, 'Ingreso') || isFinancialType(movement?.type, 'Yo debo')) return balances;
  const amount = roundCLP(movement?.amount);
  if (account === 'tc') {
    const cardAmount = roundCLP(getOpenCreditCardContribution({ ...movement, paidWithCreditCard: true }));
    if (cardAmount === 0) return balances;
    return {
      ...balances,
      tc_deuda: Math.max(0, roundCLP(balances.tc_deuda) + (reverse ? -cardAmount : cardAmount))
    };
  }
  if (!['itau', 'scotia'].includes(account)) return balances;
  return {
    ...balances,
    [account]: roundCLP(balances[account]) + (reverse ? amount : -amount)
  };
};

export const adjustMovementPaymentBalances = (balances, previousMovement, nextMovement) => (
  applyMovementPaymentToBalances(
    applyMovementPaymentToBalances(balances, previousMovement, { reverse: true }),
    nextMovement
  )
);

export const adjustCreditCardDebt = (currentDebt, previousMovement, nextMovement) => Math.max(
  0,
  parseRawNumber(currentDebt)
    + getOpenCreditCardContribution(nextMovement)
    - getOpenCreditCardContribution(previousMovement)
);

