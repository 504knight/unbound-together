package battle

import (
	"os"
	"regexp"
	"strconv"
	"strings"
	"testing"
)

// The web app's table (gym-leaders.ts) and the server's must agree: the server decides.
func TestGymTableMatchesTheWebTable(t *testing.T) {
	src, err := os.ReadFile("../../../web/src/lib/campaign/gym-leaders.ts")
	if err != nil {
		t.Fatal(err)
	}
	rows := regexp.MustCompile(`leader\((\d), '[^']+', \[([^\]]+)\]`).FindAllStringSubmatch(string(src), -1)
	n := 0
	for _, r := range rows {
		gym, _ := strconv.Atoi(r[1])
		for _, id := range strings.Split(r[2], ",") {
			v, err := strconv.ParseUint(strings.TrimPrefix(strings.TrimSpace(id), "0x"), 16, 32)
			if err != nil {
				t.Fatal(err)
			}
			if g, ok := GymForTrainer(uint32(v)); !ok || g != gym {
				t.Fatalf("trainer 0x%x: server says gym %d (%v), web says %d", v, g, ok, gym)
			}
			n++
		}
	}
	if n != 32 {
		t.Fatalf("parsed %d IDs, want 32", n)
	}
}
