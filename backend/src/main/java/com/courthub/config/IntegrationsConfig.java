package com.courthub.config;

import com.courthub.common.Http;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;

/** The HTTP client used for Razorpay, Twilio and Resend (replaced by a fake in tests). */
@Configuration
public class IntegrationsConfig {
  @Bean
  public Http http() {
    return new Http();
  }
}
