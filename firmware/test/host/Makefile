# Host-side tests for firmware/lib. Plain g++/clang++, no PlatformIO needed.
#   make -C firmware/test/host          build and run the tests
#   make -C firmware/test/host wavs     write example placeholder WAVs to build/
CXX ?= g++
CXXFLAGS ?= -O2 -g
CXXFLAGS += -std=c++11 -Wall -Wextra -I../../lib/note_checker
# The core must stay single-precision: the ESP32-S3 FPU has no doubles.
CORE_FLAGS = -Wdouble-promotion -Wfloat-conversion -Werror

BUILD = build
OBJS = $(BUILD)/note_checker.o $(BUILD)/synth.o $(BUILD)/wav.o

test: $(BUILD)/run_tests
	./$(BUILD)/run_tests $(ARGS)

wavs: $(BUILD)/make_wavs
	./$(BUILD)/make_wavs $(BUILD)

$(BUILD)/run_tests: $(BUILD)/test_main.o $(OBJS)
	$(CXX) $(CXXFLAGS) -o $@ $^ -lm

$(BUILD)/make_wavs: $(BUILD)/make_wavs.o $(BUILD)/synth.o $(BUILD)/wav.o
	$(CXX) $(CXXFLAGS) -o $@ $^ -lm

$(BUILD)/note_checker.o: ../../lib/note_checker/note_checker.cpp ../../lib/note_checker/note_checker.h | $(BUILD)
	$(CXX) $(CXXFLAGS) $(CORE_FLAGS) -c -o $@ $<

$(BUILD)/%.o: %.cpp synth.h wav.h ../../lib/note_checker/note_checker.h | $(BUILD)
	$(CXX) $(CXXFLAGS) -c -o $@ $<

$(BUILD):
	mkdir -p $(BUILD)

clean:
	rm -rf $(BUILD)

.PHONY: test wavs clean
