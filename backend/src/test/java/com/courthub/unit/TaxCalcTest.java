package com.courthub.unit;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertTrue;

import com.courthub.tax.TaxService;
import com.courthub.tax.TaxService.LineIn;
import com.courthub.tax.TaxService.Result;
import com.courthub.tax.TaxService.Settings;
import java.util.List;
import org.junit.jupiter.api.Test;

/** The bill calculation: rates, discount, service charge, packaging, prices with tax, round-off. */
class TaxCalcTest {
  private static Settings s(boolean inclusive, int scBp, boolean roundOff) {
    return new Settings("gst", "27AAPFU0939F1ZV", "Test Foods Pvt Ltd", inclusive, 500, scBp, roundOff);
  }

  @Test
  void pricesWithoutTaxAddTaxPerRate() {
    // ₹200 of food at 5% and ₹100 of drinks at 18%.
    Result r = TaxService.compute(s(false, 0, false), List.of(new LineIn(20000, 500), new LineIn(10000, 1800)), 0, false, 0);
    assertEquals(30000, r.subtotal());
    assertEquals(1000 + 1800, r.tax());
    assertEquals(32800, r.total());
    assertEquals(2, r.rates().size());
    assertEquals(new TaxService.Rate(500, 20000, 1000), r.rates().get(0));
    assertEquals(new TaxService.Rate(1800, 10000, 1800), r.rates().get(1));
  }

  @Test
  void discountIsSharedAcrossRatesAndTaxIsOnWhatIsLeft() {
    Result r = TaxService.compute(s(false, 0, false), List.of(new LineIn(20000, 500), new LineIn(10000, 1800)), 3000, false, 0);
    assertEquals(3000, r.discount());
    assertEquals(18000, r.rates().get(0).taxableCents());
    assertEquals(9000, r.rates().get(1).taxableCents());
    assertEquals(900 + 1620, r.tax());
    assertEquals(27000 + 2520, r.total());
    assertEquals(r.subtotal() - r.discount() + r.tax(), r.total(), "the bill adds up");
  }

  @Test
  void pricesWithTaxShowTheTaxInsideThem() {
    Result r = TaxService.compute(s(true, 0, false), List.of(new LineIn(10500, 500)), 0, false, 0);
    assertEquals(10500, r.total(), "the guest pays the menu price");
    assertEquals(new TaxService.Rate(500, 10000, 500), r.rates().get(0));
  }

  @Test
  void serviceChargePackagingAndRoundOff() {
    // ₹333.33 food at 5%, 10% service charge (taxed at the usual 5%), ₹10 packaging, rounded to the rupee.
    Result r = TaxService.compute(s(false, 1000, true), List.of(new LineIn(33333, 500)), 0, true, 1000);
    assertEquals(3333, r.serviceCharge());
    assertEquals(1000, r.packaging());
    long beforeRound = 33333 + 3333 + 1000 + Math.round((33333 + 3333 + 1000) * 0.05);
    assertEquals(Math.round(beforeRound / 100.0) * 100, r.total());
    assertEquals(r.total() - beforeRound, r.roundOff());
    assertEquals(0, r.total() % 100);
    assertEquals(r.subtotal() - r.discount() + r.serviceCharge() + r.packaging() + r.tax() + r.roundOff(), r.total());
  }

  @Test
  void gstinChecksItsLastCharacter() {
    assertTrue(TaxService.validGstin("27AAPFU0939F1ZV"));
    assertFalse(TaxService.validGstin("27AAPFU0939F1ZW"), "wrong check character");
    assertFalse(TaxService.validGstin("27AAPFU0939F1Z"), "too short");
    assertFalse(TaxService.validGstin("27aapfu0939f1zv"), "lower case");
  }
}
