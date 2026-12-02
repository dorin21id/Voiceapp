from app.pipeline import Turn, Word, build_segments


def W(s, e, t):
    return Word(s, e, t)


def test_groups_words_by_speaker_and_relabels_in_order():
    words = [W(0, 0.5, " Bună"), W(0.5, 1.0, " ziua."), W(1.2, 1.6, " Salut,"), W(1.6, 2.0, " ce"), W(2.0, 2.3, " faci?")]
    turns = [Turn(0, 1.05, 3), Turn(1.1, 2.5, 1)]  # id-uri brute arbitrare de la clustering
    segs = build_segments(words, turns)
    assert [(s["speaker"], s["text"]) for s in segs] == [(0, "Bună ziua."), (1, "Salut, ce faci?")]


def test_word_outside_any_turn_goes_to_nearest_speaker():
    words = [W(0, 0.5, " Unu"), W(5.0, 5.4, " doi")]
    turns = [Turn(0, 0.6, 0), Turn(5.5, 7, 1)]
    segs = build_segments(words, turns)
    assert [s["speaker"] for s in segs] == [0, 1]


def test_long_pause_starts_new_paragraph_same_speaker():
    words = [W(0, 1, " A."), W(10, 11, " B.")]
    segs = build_segments(words, [Turn(0, 12, 0)], paragraph_gap=2.5)
    assert len(segs) == 2 and all(s["speaker"] == 0 for s in segs)


def test_no_turns_means_single_speaker():
    segs = build_segments([W(0, 1, " Doar"), W(1, 2, " eu.")], [])
    assert segs == [{"speaker": 0, "start": 0, "end": 2, "text": "Doar eu."}]


def test_speaker_map_summarises_who_spoke_when():
    from app.jobs import speaker_map

    segs = [{"speaker": 0, "start": 0, "end": 30}, {"speaker": 1, "start": 30, "end": 45}, {"speaker": 0, "start": 45, "end": 60}]
    m = speaker_map(segs, 60, buckets=12)
    assert [s for s, _ in m] == [0, 1, 0]
    assert abs(sum(f for _, f in m) - 1) < 0.01
    assert m[0][1] == 0.5
    assert speaker_map([], 60) == []
