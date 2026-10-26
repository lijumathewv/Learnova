import { Controller, Get } from "@nestjs/common";

/**
 * Liveness probe: reports that the process is serving requests.
 *
 * It deliberately does not touch PostgreSQL or Redis: a dependency failure must
 * not make an orchestrator kill otherwise healthy instances. Registration
 * protects itself with a fail-closed throttle (503) instead.
 */
@Controller("health")
export class HealthController {
  @Get()
  getHealth(): { status: "ok"; service: "learnpassport-api" } {
    return { status: "ok", service: "learnpassport-api" };
  }
}
