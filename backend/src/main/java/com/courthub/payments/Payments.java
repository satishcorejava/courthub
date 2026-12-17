package com.courthub.payments;

import com.courthub.common.Http;
import com.courthub.common.SecretBox;
import com.courthub.config.AppProperties;
import com.courthub.tenant.TenantRow;
import java.util.List;
import org.springframework.stereotype.Service;

/** Picks the payment gateway for a business: its own Razorpay account, else the simulator in development. */
@Service
public class Payments {
  private final AppProperties props;
  private final SecretBox secrets;
  private final Http http;

  public Payments(AppProperties props, SecretBox secrets, Http http) {
    this.props = props;
    this.secrets = secrets;
    this.http = http;
  }

  public boolean devMock() {
    return props.mockPayments();
  }

  private PaymentGateway razorpay(TenantRow t) {
    if (!t.razorpayConnected()) return null;
    return new Gateways.Razorpay(t.razorpayKeyId(), secrets.decrypt(t.razorpayKeySecretEnc()), secrets.decrypt(t.razorpayWebhookSecretEnc()), http);
  }

  public PaymentGateway forTenant(TenantRow t) {
    PaymentGateway g = razorpay(t);
    return g != null ? g : devMock() ? new Gateways.Mock() : null;
  }

  public PaymentGateway gatewayFor(TenantRow t, String name) {
    if ("razorpay".equals(name)) return razorpay(t);
    if ("mock".equals(name) && devMock()) return new Gateways.Mock();
    return null;
  }

  public List<String> methodsFor(TenantRow t) {
    return t.razorpayConnected() || devMock() ? List.of("upi", "card", "cash") : List.of("cash");
  }

  public boolean validKeys(String keyId, String keySecret) {
    return Gateways.Razorpay.validKeys(keyId, keySecret, http);
  }

  public String encrypt(String plain) {
    return secrets.encrypt(plain);
  }
}
