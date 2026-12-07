import { describe, expect, it } from 'vitest';
import {
  adjustCreditCardDebt,
  adjustMovementPaymentBalances,
  applyMovementPaymentToBalances,
  applyFixedPaymentToBalances,
  applyKarlaPaymentToBalance,
  calculateDebtContribution,
  calculateCardBatchSubtotal,
  calculateCardReconciliation,
  calculateInstallmentStatus,
  calculatePendingFixedDebt,
  calculateRealLiquidity,
  calculateTotals,
  getOpenFixedCreditCardContribution,
  normalizeMovementDate,
  parseRawNumber,
  roundCLP
} from '../utils/finance.js';

describe('cálculos financieros', () => {
  it('interpreta montos chilenos y decimales', () => {
    expect(parseRawNumber('$ 1.234.567')).toBe(1234567);
    expect(parseRawNumber('-12.500')).toBe(-12500);
    expect(parseRawNumber('1.234,50')).toBe(1234.5);
    expect(roundCLP('457.284,5')).toBe(457_285);
    expect(normalizeMovementDate('7/12/2026')).toBe('2026-12-07');
    expect(normalizeMovementDate('2026-12-07')).toBe('2026-12-07');
  });

  it('calcula ingresos, gastos compartidos y deuda', () => {
    const totals = calculateTotals([
      { amount: 1_000_000, type: 'Ingreso' },
      { amount: 100_000, type: 'Individual' },
      { amount: 80_000, type: 'Compartido' },
      { amount: 30_000, type: 'Préstamo' },
      { amount: 10_000, type: 'Yo debo' }
    ]);
    expect(totals).toEqual({
      income: 1_000_000,
      indiv: 150_000,
      shared: 80_000,
      debt: 60_000,
      receivable: 70_000,
      payable: 10_000
    });
  });

  it('excluye de la deuda registros pagados', () => {
    expect(calculateDebtContribution({ amount: 50_000, type: 'Compartido', isPaid: true })).toBe(0);
  });

  it('separa el pago de una cuota del reembolso de Karla', () => {
    const plan = {
      totalAmount: 120_000,
      installments: 3,
      startMonth: '2026-12',
      type: 'Compartido',
      paidMonths: ['2026-12'],
      karlaPaidMonths: []
    };
    const pending = calculateInstallmentStatus(plan, '2026-12');
    expect(pending).toMatchObject({ isPaid: true, karlaIsPaid: false });
    expect(calculateDebtContribution({ ...pending, type: plan.type, amount: pending.monthlyAmount })).toBe(20_000);

    const reimbursed = calculateInstallmentStatus({ ...plan, karlaPaidMonths: ['2026-12'] }, '2026-12');
    expect(reimbursed).toMatchObject({ isPaid: true, karlaIsPaid: true });
    expect(calculateDebtContribution({ ...reimbursed, type: plan.type, amount: reimbursed.monthlyAmount })).toBe(0);
  });

  it('distribuye el residuo en la última cuota sin alterar el total', () => {
    const plan = { totalAmount: 100_000, installments: 3, startMonth: '2026-01', type: 'Individual' };
    const amounts = ['2026-01', '2026-02', '2026-03'].map(month => calculateInstallmentStatus(plan, month).monthlyAmount);
    expect(amounts).toEqual([33_333, 33_333, 33_334]);
    expect(amounts.reduce((sum, amount) => sum + amount, 0)).toBe(100_000);
  });

  it('ajusta la deuda TC al editar, desmarcar o liquidar una compra', () => {
    const oldMovement = { amount: 50_000, paidWithCreditCard: true, creditCardSettled: false };
    expect(adjustCreditCardDebt(50_000, oldMovement, { ...oldMovement, amount: 70_000 })).toBe(70_000);
    expect(adjustCreditCardDebt(50_000, oldMovement, { ...oldMovement, paidWithCreditCard: false })).toBe(0);
    expect(adjustCreditCardDebt(0, { ...oldMovement, creditCardSettled: true }, { ...oldMovement, amount: 80_000, creditCardSettled: true })).toBe(0);
  });

  it('descuenta, revierte y cambia la cuenta bancaria de un movimiento', () => {
    const balances = { itau: 200_000, scotia: 100_000, tc_deuda: 20_000 };
    const original = { amount: 50_000, type: 'Compartido', paymentAccount: 'itau' };
    expect(applyMovementPaymentToBalances(balances, original)).toEqual({
      itau: 150_000,
      scotia: 100_000,
      tc_deuda: 20_000
    });
    expect(applyMovementPaymentToBalances(
      applyMovementPaymentToBalances(balances, original),
      original,
      { reverse: true }
    )).toEqual(balances);

    const edited = { ...original, amount: 70_000, paymentAccount: 'scotia' };
    expect(adjustMovementPaymentBalances(
      applyMovementPaymentToBalances(balances, original),
      original,
      edited
    )).toEqual({
      itau: 200_000,
      scotia: 30_000,
      tc_deuda: 20_000
    });
  });

  it('agrega deuda TC y no descuenta ingresos ni registros Yo debo', () => {
    const balances = { itau: 200_000, scotia: 100_000, tc_deuda: 20_000 };
    expect(applyMovementPaymentToBalances(balances, { amount: 40_000, type: 'Individual', paymentAccount: 'tc' }).tc_deuda).toBe(60_000);
    expect(applyMovementPaymentToBalances(balances, { amount: 40_000, type: 'Ingreso', paymentAccount: 'itau' })).toBe(balances);
    expect(applyMovementPaymentToBalances(balances, { amount: 40_000, type: 'Yo debo', paymentAccount: 'itau' })).toBe(balances);
  });

  it('descuenta un gasto fijo del banco o lo suma a la deuda TC', () => {
    const balances = { itau: 200_000, scotia: 100_000, tc_deuda: 20_000 };
    const expense = { amount: 50_000 };
    expect(applyFixedPaymentToBalances(balances, expense, 'itau')).toMatchObject({ itau: 150_000, tc_deuda: 20_000 });
    expect(applyFixedPaymentToBalances(balances, expense, 'tc')).toMatchObject({ itau: 200_000, tc_deuda: 70_000 });
    expect(applyFixedPaymentToBalances({ ...balances, itau: 150_000 }, expense, 'itau', { reverse: true })).toMatchObject({ itau: 200_000 });
  });

  it('registra el pago de Karla en la cuenta seleccionada respetando el signo', () => {
    const balances = { itau: 100_000, scotia: 200_000 };
    expect(applyKarlaPaymentToBalance(balances, 'scotia', 40_000).scotia).toBe(240_000);
    expect(applyKarlaPaymentToBalance(balances, 'itau', -30_000).itau).toBe(70_000);
    expect(applyKarlaPaymentToBalance({ ...balances, itau: 56_413 }, 'itau', 400_871.5).itau).toBe(457_285);
  });

  it('calcula deuda fija pendiente y liquidez sin duplicar pagos', () => {
    const fixedDebt = calculatePendingFixedDebt([
      { amount: 80_000, type: 'Individual', isPaid: false },
      { amount: 60_000, type: 'Compartido', isPaid: false },
      { amount: 30_000, type: 'Individual', isPaid: true },
      { amount: 20_000, type: 'Yo debo', isPaid: false }
    ]);
    expect(fixedDebt).toBe(140_000);
    expect(calculateRealLiquidity({
      bankBalances: 500_000,
      netReceivable: 80_000,
      fixedDebt,
      creditCardDebt: 70_000
    })).toBe(370_000);
  });

  it('actualiza el cobro neto al editar o eliminar un registro Yo debo', () => {
    const original = [
      { id: 'compartido', amount: 943_524, type: 'Compartido' },
      { id: 'descuento', amount: 62_990, type: 'Yo debo' }
    ];
    expect(calculateTotals(original)).toMatchObject({
      receivable: 471_762,
      payable: 62_990,
      debt: 408_772
    });
    expect(calculateRealLiquidity({
      bankBalances: 328_661,
      netReceivable: 408_772,
      fixedDebt: 68_115,
      creditCardDebt: 293_788
    })).toBe(375_530);

    const edited = original.map(item => (
      item.id === 'descuento' ? { ...item, amount: 70_000 } : item
    ));
    expect(calculateTotals(edited).debt).toBe(401_762);

    const deleted = original.filter(item => item.id !== 'descuento');
    expect(calculateTotals(deleted).debt).toBe(471_762);
  });

  it('reconoce solo gastos fijos de TC pagados y aún no liquidados', () => {
    const expense = { amount: 45_000, paidWithCreditCard: true, paidMonths: ['2026-12'] };
    expect(getOpenFixedCreditCardContribution(expense, '2026-12')).toBe(45_000);
    expect(getOpenFixedCreditCardContribution({ ...expense, creditCardSettledMonths: ['2026-12'] }, '2026-12')).toBe(0);
  });

  it('concilia el subtotal de la carga bancaria con la deuda TC registrada', () => {
    const items = [
      { amount: 100_000 },
      { amount: 50_000 },
      { amount: 30_000, isExcluded: true },
      { amount: -20_000, isExcluded: true }
    ];
    expect(calculateCardBatchSubtotal(items)).toBe(150_000);
    expect(calculateCardReconciliation(items, 150_000)).toMatchObject({
      difference: 0,
      absoluteDifference: 0,
      isReconciled: true,
      direction: 'equal'
    });
    expect(calculateCardReconciliation(items, 165_000)).toMatchObject({
      difference: 15_000,
      absoluteDifference: 15_000,
      direction: 'debt-higher'
    });
    expect(calculateCardReconciliation(items, 140_000)).toMatchObject({
      difference: -10_000,
      absoluteDifference: 10_000,
      direction: 'batch-higher'
    });
  });
});

