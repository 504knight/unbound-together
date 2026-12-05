package battle

// gymLeaders maps each gym leader trainer ID to its gym (docs/research/gym-leaders.md).
// Each gym has four IDs, picked by var 0x50DF. The web app has the same table
// (apps/web/src/lib/campaign/gym-leaders.ts); gyms_test.go keeps them equal.
var gymLeaders = map[uint32]int{}

func init() {
	for gym, ids := range [8][4]uint32{
		{0x006, 0x2cf, 0x2d0, 0x2d1}, // Mirskle
		{0x19f, 0x2d2, 0x2d3, 0x2d4}, // Véga
		{0x014, 0x2d5, 0x2d6, 0x2d7}, // Alice
		{0x1a0, 0x2d8, 0x2d9, 0x2da}, // Mel
		{0x1a2, 0x2db, 0x2dc, 0x2dd}, // Galavan
		{0x1a3, 0x2e1, 0x2e2, 0x2e3}, // Big Mo
		{0x1a1, 0x2de, 0x2df, 0x2e0}, // Tessy
		{0x1a4, 0x2e4, 0x2e5, 0x2e6}, // Benjamin
	} {
		for _, id := range ids {
			gymLeaders[id] = gym + 1
		}
	}
}

// GymForTrainer returns the gym (1-8) whose leader has this trainer ID.
func GymForTrainer(trainerID uint32) (int, bool) {
	g, ok := gymLeaders[trainerID]
	return g, ok
}
