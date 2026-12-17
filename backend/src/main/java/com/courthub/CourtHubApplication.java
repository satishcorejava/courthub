package com.courthub;

import org.springframework.boot.SpringApplication;
import org.springframework.boot.autoconfigure.SpringBootApplication;
import org.springframework.boot.autoconfigure.security.servlet.UserDetailsServiceAutoConfiguration;
import org.springframework.boot.context.properties.ConfigurationPropertiesScan;
import org.springframework.scheduling.annotation.EnableScheduling;

@SpringBootApplication(exclude = UserDetailsServiceAutoConfiguration.class)
@ConfigurationPropertiesScan
@EnableScheduling
public class CourtHubApplication {
  public static void main(String[] args) {
    SpringApplication app = new SpringApplication(CourtHubApplication.class);
    // Break-glass runs beside a live server: no fixed port, only reachable from this machine, then it exits.
    if (java.util.Arrays.stream(args).anyMatch(x -> x.startsWith("--break-glass="))) {
      // System properties outrank application.yml and environment variables, so this never takes the live port.
      System.setProperty("server.port", "0");
      System.setProperty("server.address", "127.0.0.1");
      System.setProperty("spring.main.banner-mode", "off");
    }
    app.run(args);
  }
}
